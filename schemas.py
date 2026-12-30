"""Схемы входных и выходных данных REST API."""
from __future__ import annotations

from datetime import datetime
from typing import Literal
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


class ProductOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    brand: str
    category: str
    purpose: str
    skin: list[str]
    description: str
    details: str
    volume: str
    key: str
    stage: str
    price: int
    image: str
    alt: str


class RegisterIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=60)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)

    @field_validator("full_name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = " ".join(value.split())
        if len(value) < 2:
            raise ValueError("Имя должно содержать не менее двух символов.")
        return value

    @field_validator("password")
    @classmethod
    def password_strength(cls, value: str) -> str:
        if not any(ch.isalpha() for ch in value) or not any(ch.isdigit() for ch in value):
            raise ValueError("Пароль должен содержать хотя бы одну букву и одну цифру.")
        return value


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    full_name: str
    email: EmailStr
    created_at: datetime


class OrderItemIn(BaseModel):
    product_id: str = Field(min_length=2, max_length=80)
    quantity: int = Field(ge=1, le=10)


class OrderCreate(BaseModel):
    customer_name: str = Field(min_length=2, max_length=60)
    phone: str = Field(min_length=10, max_length=30)
    email: EmailStr
    delivery: Literal["courier", "pickup"]
    items: list[OrderItemIn] = Field(min_length=1, max_length=20)

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value: str) -> str:
        digits = "".join(ch for ch in value if ch.isdigit())
        if len(digits) < 10 or len(digits) > 15:
            raise ValueError("Номер телефона должен содержать от 10 до 15 цифр.")
        return value


class ContactCreate(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    email: EmailStr
    topic: Literal["question", "delivery", "other"]
    message: str = Field(min_length=10, max_length=1000)

    @field_validator("name")
    @classmethod
    def clean_contact_name(cls, value: str) -> str:
        return " ".join(value.split())


class OrderItemOut(BaseModel):
    product_id: str
    product_name: str
    quantity: int
    unit_price: int
    line_total: int


class OrderOut(BaseModel):
    id: int
    customer_name: str
    delivery_method: str
    subtotal: int
    delivery_cost: int
    total: int
    status: str
    created_at: datetime
    items: list[OrderItemOut]
