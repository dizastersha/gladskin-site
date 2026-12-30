"""Серверное приложение интернет-магазина GladSkin."""
from __future__ import annotations

import json
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from database import Base, SessionLocal, engine, get_db
from models import ContactMessage, Order, OrderItem, Product, User
from schemas import ContactCreate, LoginIn, OrderCreate, OrderOut, ProductOut, RegisterIn, UserOut
from security import create_session, delete_session, hash_password, optional_user, require_user, verify_password

load_dotenv()
ROOT = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT / "public"
PRODUCTS_FILE = ROOT / "data" / "products.json"


def seed_products() -> None:
    """Первичное заполнение каталога демонстрационными товарами."""
    with SessionLocal() as db:
        records = json.loads(PRODUCTS_FILE.read_text(encoding="utf-8"))
        for item in records:
            current = db.get(Product, item["id"])
            if current is None:
                db.add(Product(**item))
            else:
                for key, value in item.items():
                    setattr(current, key, value)
        db.commit()


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    seed_products()
    yield


app = FastAPI(
    title="GladSkin API",
    description="REST API учебного интернет-магазина GladSkin. Регистрация, авторизация, каталог, заказы и обращения.",
    version="1.0.0",
    docs_url="/api/docs",
    redoc_url="/api/redoc",
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)


@app.get("/api/health", tags=["Служебные"], summary="Проверка доступности сервера")
def health():
    return {"status": "ok", "service": "GladSkin API"}


@app.get("/api/products", response_model=list[ProductOut], tags=["Каталог"], summary="Получить товары каталога")
def list_products(
    q: str | None = Query(default=None, max_length=100),
    category: str | None = Query(default=None, max_length=80),
    sort: str = Query(default="popular", pattern="^(popular|cheap|expensive|az)$"),
    db: Session = Depends(get_db),
):
    products = list(db.scalars(select(Product)).all())
    def norm(value: str) -> str:
        return value.casefold().replace("ё", "е").strip()
    if q:
        term = norm(q)
        products = [p for p in products if term in norm(" ".join([
            p.name, p.brand, p.category, p.purpose, p.description, p.details, p.volume, *p.skin
        ]))]
    if category:
        products = [p for p in products if norm(p.category) == norm(category)]
    if sort == "cheap":
        products.sort(key=lambda p: p.price)
    elif sort == "expensive":
        products.sort(key=lambda p: p.price, reverse=True)
    elif sort == "az":
        products.sort(key=lambda p: p.name.casefold())
    return products


@app.get("/api/products/{product_id}", response_model=ProductOut, tags=["Каталог"], summary="Получить один товар")
def get_product(product_id: str, db: Session = Depends(get_db)):
    product = db.get(Product, product_id)
    if product is None:
        raise HTTPException(status_code=404, detail="Товар не найден.")
    return product


@app.post("/api/auth/register", response_model=UserOut, status_code=201, tags=["Пользователи"], summary="Регистрация пользователя")
def register(payload: RegisterIn, response: Response, db: Session = Depends(get_db)):
    email = str(payload.email).lower()
    existing = db.scalar(select(User).where(User.email == email))
    if existing:
        raise HTTPException(status_code=409, detail="Пользователь с таким e-mail уже зарегистрирован.")
    user = User(full_name=payload.full_name, email=email, password_hash=hash_password(payload.password))
    db.add(user)
    db.commit()
    db.refresh(user)
    create_session(user, db, response)
    return user


@app.post("/api/auth/login", response_model=UserOut, tags=["Пользователи"], summary="Вход в личный кабинет")
def login(payload: LoginIn, response: Response, db: Session = Depends(get_db)):
    email = str(payload.email).lower()
    user = db.scalar(select(User).where(User.email == email))
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Неверный e-mail или пароль.")
    create_session(user, db, response)
    return user


@app.post("/api/auth/logout", status_code=204, tags=["Пользователи"], summary="Выход из личного кабинета")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    delete_session(request, response, db)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@app.get("/api/auth/me", response_model=UserOut, tags=["Пользователи"], summary="Текущий пользователь")
def current_user(request: Request, db: Session = Depends(get_db)):
    return require_user(request, db)


@app.post("/api/orders", status_code=201, tags=["Заказы"], summary="Создать заказ")
def create_order(payload: OrderCreate, request: Request, db: Session = Depends(get_db)):
    user = require_user(request, db)
    product_ids = [item.product_id for item in payload.items]
    if len(set(product_ids)) != len(product_ids):
        raise HTTPException(status_code=422, detail="Один товар не должен повторяться в списке. Измените его количество.")
    products = {p.id: p for p in db.scalars(select(Product).where(Product.id.in_(product_ids))).all()}
    if len(products) != len(product_ids):
        raise HTTPException(status_code=422, detail="В корзине есть товар, которого нет в каталоге.")
    subtotal = sum(products[item.product_id].price * item.quantity for item in payload.items)
    delivery_cost = 0 if payload.delivery == "pickup" or subtotal >= 3000 else 300
    order = Order(
        user_id=user.id,
        customer_name=payload.customer_name,
        phone=payload.phone,
        email=str(payload.email).lower(),
        delivery_method=payload.delivery,
        subtotal=subtotal,
        delivery_cost=delivery_cost,
        total=subtotal + delivery_cost,
        status="Принят",
    )
    db.add(order)
    db.flush()
    for item in payload.items:
        product = products[item.product_id]
        db.add(OrderItem(
            order_id=order.id,
            product_id=product.id,
            product_name=product.name,
            quantity=item.quantity,
            unit_price=product.price,
            line_total=product.price * item.quantity,
        ))
    db.commit()
    db.refresh(order)
    return {
        "id": order.id,
        "status": order.status,
        "subtotal": order.subtotal,
        "delivery_cost": order.delivery_cost,
        "total": order.total,
        "created_at": order.created_at,
    }


@app.get("/api/orders", response_model=list[OrderOut], tags=["Заказы"], summary="История заказов пользователя")
def my_orders(request: Request, db: Session = Depends(get_db)):
    user = require_user(request, db)
    orders = db.scalars(
        select(Order).options(selectinload(Order.items)).where(Order.user_id == user.id).order_by(Order.created_at.desc())
    ).all()
    return [
        OrderOut(
            id=order.id,
            customer_name=order.customer_name,
            delivery_method=order.delivery_method,
            subtotal=order.subtotal,
            delivery_cost=order.delivery_cost,
            total=order.total,
            status=order.status,
            created_at=order.created_at,
            items=[{
                "product_id": item.product_id,
                "product_name": item.product_name,
                "quantity": item.quantity,
                "unit_price": item.unit_price,
                "line_total": item.line_total,
            } for item in order.items],
        )
        for order in orders
    ]


@app.post("/api/contact", status_code=201, tags=["Обратная связь"], summary="Сохранить обращение")
def create_contact(payload: ContactCreate, request: Request, db: Session = Depends(get_db)):
    user = optional_user(request, db)
    message = ContactMessage(
        user_id=user.id if user else None,
        name=payload.name,
        email=str(payload.email).lower(),
        topic=payload.topic,
        message=payload.message,
    )
    db.add(message)
    db.commit()
    db.refresh(message)
    return {"id": message.id, "message": "Обращение сохранено. Спасибо за сообщение."}


# Статические страницы подключаются после API-маршрутов, чтобы не перехватывать /api/*.
app.mount("/", StaticFiles(directory=PUBLIC_DIR, html=True), name="public")
