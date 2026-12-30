/* GladSkin — клиентская логика каталога, форм, корзины и личного кабинета. */
(() => {
  'use strict';

  const CART_KEY = 'gladskin-cart-v3';
  const DELIVERY_PRICE = 300;
  const FREE_DELIVERY_FROM = 3000;
  let products = [];
  let currentUser = null;

  const formatPrice = (value) => `${new Intl.NumberFormat('ru-RU').format(value)} ₽`;
  const normalize = (value) => String(value ?? '').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').trim();
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  async function apiRequest(url, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers,
    });
    if (response.status === 204) return null;
    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = { detail: raw }; }
    }
    if (!response.ok) {
      const detail = Array.isArray(data?.detail)
        ? data.detail.map((item) => item.msg || 'Проверьте введённые данные.').join(' ')
        : (data?.detail || `Ошибка запроса: ${response.status}`);
      throw new Error(String(detail));
    }
    return data;
  }

  function setStatus(element, message, state = '') {
    if (!element) return;
    element.textContent = message;
    if (state) element.dataset.state = state;
    else delete element.dataset.state;
  }

  function readCart() {
    try {
      const value = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      if (!Array.isArray(value)) return [];
      return value.filter((row) => products.some((product) => product.id === row.id))
        .map((row) => ({ id: row.id, quantity: Math.min(10, Math.max(1, Number.parseInt(row.quantity, 10) || 1)) }));
    } catch (error) {
      console.warn('Не удалось прочитать корзину:', error);
      return [];
    }
  }

  function writeCart(cart) {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
      return true;
    } catch (error) {
      console.error('Не удалось сохранить корзину:', error);
      return false;
    }
  }

  function addToCart(id, quantity = 1) {
    if (!products.some((product) => product.id === id)) return false;
    const cart = readCart();
    const amount = Math.max(1, Math.min(10, Number.parseInt(quantity, 10) || 1));
    const existing = cart.find((row) => row.id === id);
    if (existing) existing.quantity = Math.min(10, existing.quantity + amount);
    else cart.push({ id, quantity: amount });
    return writeCart(cart);
  }

  function cardMarkup(product) {
    const skin = (product.skin || []).filter((item) => item !== 'Для губ').slice(0, 3);
    const skinText = skin.length ? skin.join(' · ') : 'Уход за губами';
    return `
      <article class="product-card">
        <a class="product-image" href="product.html?id=${encodeURIComponent(product.id)}" aria-label="Подробнее: ${escapeHtml(product.name)}">
          <img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.alt)}" width="370" height="249" loading="lazy">
        </a>
        <div class="product-info">
          <p class="product-type">${escapeHtml(product.category)}</p>
          <h2><a href="product.html?id=${encodeURIComponent(product.id)}">${escapeHtml(product.name)}</a></h2>
          <p class="product-description">${escapeHtml(product.description)}</p>
          <p class="product-skin">${escapeHtml(skinText)}</p>
          <p class="price">${formatPrice(product.price)}</p>
          <div class="card-actions"><a class="text-link" href="product.html?id=${encodeURIComponent(product.id)}">Подробнее</a><button class="button button-small" type="button" data-add-card="${escapeHtml(product.id)}">В корзину</button></div>
        </div>
      </article>`;
  }

  function updateAccountLinks(user) {
    document.querySelectorAll('[data-account-link]').forEach((link) => {
      link.textContent = user ? 'Личный кабинет' : 'Войти';
      link.setAttribute('aria-label', user ? `Личный кабинет: ${user.full_name}` : 'Вход в личный кабинет');
    });
  }

  async function refreshUser() {
    try {
      currentUser = await apiRequest('/api/auth/me');
    } catch {
      currentUser = null;
    }
    updateAccountLinks(currentUser);
    return currentUser;
  }

  async function loadProducts() {
    const featured = document.querySelector('[data-featured-products]');
    const catalogGrid = document.querySelector('#product-grid');
    try {
      products = await apiRequest('/api/products');
      if (featured) featured.innerHTML = products.slice(0, 6).map(cardMarkup).join('');
      if (catalogGrid) initCatalog();
      if (document.querySelector('[data-product-page]')) initProductPage();
      if (document.querySelector('#cart-layout')) initCart();
    } catch (error) {
      if (featured) featured.innerHTML = '<p class="form-status" data-state="error">Не удалось загрузить каталог. Проверьте, запущен ли сервер GladSkin.</p>';
      if (catalogGrid) setStatus(document.querySelector('#catalog-status'), 'Не удалось получить каталог с сервера. Обновите страницу позднее.', 'error');
      console.error('Ошибка загрузки каталога:', error);
    }
  }

  // Каталог: параметры фильтра отправляются серверу методом GET.
  function initCatalog() {
    const form = document.querySelector('#catalog-filter-form');
    if (!form) return;
    const search = document.querySelector('#search');
    const category = document.querySelector('#category');
    const sort = document.querySelector('#sort');
    const grid = document.querySelector('#product-grid');
    const status = document.querySelector('#catalog-status');
    const empty = document.querySelector('#empty-state');
    let searchTimer = null;

    async function renderResults() {
      const params = new URLSearchParams();
      if (search.value.trim()) params.set('q', search.value.trim());
      if (category.value) params.set('category', category.value);
      if (sort.value && sort.value !== 'popular') params.set('sort', sort.value);
      const query = params.toString();
      grid.replaceChildren();
      empty.hidden = true;
      setStatus(status, 'Обновляю список товаров…', 'loading');
      try {
        const found = await apiRequest(`/api/products${query ? `?${query}` : ''}`);
        grid.innerHTML = found.map(cardMarkup).join('');
        grid.hidden = found.length === 0;
        empty.hidden = found.length !== 0;
        setStatus(status, found.length ? `Найдено товаров: ${found.length}. Результаты получены с сервера GladSkin.` : 'По заданным условиям товары не найдены. Измените запрос или сбросьте фильтры.', found.length ? 'success' : '');
      } catch (error) {
        grid.hidden = true;
        setStatus(status, `Не удалось обновить каталог: ${error.message}`, 'error');
      }
    }

    form.addEventListener('submit', (event) => { event.preventDefault(); renderResults(); });
    [category, sort].forEach((field) => field.addEventListener('change', renderResults));
    search.addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(renderResults, 250);
    });
    form.addEventListener('reset', (event) => {
      event.preventDefault();
      search.value = ''; category.value = ''; sort.value = 'popular';
      renderResults(); search.focus();
    });
    grid.addEventListener('click', (event) => {
      const button = event.target.closest('[data-add-card]');
      if (!button) return;
      const product = products.find((item) => item.id === button.dataset.addCard);
      if (product && addToCart(product.id, 1)) {
        button.textContent = 'Добавлено';
        button.classList.add('button-added');
        setStatus(status, `«${product.name}» добавлен в корзину.`, 'success');
      }
    });
    renderResults();
  }

  // Страница конкретного товара получает актуальную запись через API.
  async function initProductPage() {
    const page = document.querySelector('[data-product-page]');
    if (!page) return;
    const params = new URLSearchParams(window.location.search);
    const productId = params.get('id') || 'the-ordinary-hyaluronic';
    const product = products.find((item) => item.id === productId);
    const status = document.querySelector('#product-cart-status');
    if (!product) {
      setStatus(status, 'Товар не найден. Вернитесь в каталог и выберите другую позицию.', 'error');
      document.querySelector('#product-name').textContent = 'Товар не найден';
      return;
    }
    document.title = `${product.name} — GladSkin`;
    const setText = (id, value) => { const element = document.getElementById(id); if (element) element.textContent = value; };
    setText('product-breadcrumb', product.name);
    setText('product-category', product.category);
    setText('product-name', product.name);
    setText('product-description', product.description);
    setText('product-price', formatPrice(product.price));
    setText('product-details', product.details);
    setText('product-volume', product.volume);
    setText('product-spec-category', product.category);
    setText('product-ingredients', product.key);
    setText('product-purpose', product.purpose);
    setText('product-stage', product.stage);
    const image = document.querySelector('#product-image');
    if (image) { image.src = product.image; image.alt = product.alt; }
    document.querySelector('#add-product-to-cart')?.addEventListener('click', () => {
      const input = document.querySelector('#product-quantity');
      const amount = Math.max(1, Math.min(10, Number.parseInt(input.value, 10) || 1));
      input.value = String(amount);
      setStatus(status, addToCart(product.id, amount) ? `«${product.name}» добавлен в корзину (${amount} шт.).` : 'Не удалось сохранить товар. Проверьте настройки браузера.', 'success');
    });
  }

  function fieldError(field) {
    const value = field.type === 'checkbox' ? field.checked : field.value.trim();
    if (field.required && !value) return 'Это поле обязательно для заполнения.';
    if (field.type === 'checkbox') return '';
    if (field.type === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) return 'Укажите адрес в формате name@example.com.';
    if (field.type === 'tel' && value) {
      const digits = value.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) return 'Номер должен содержать от 10 до 15 цифр.';
    }
    if ((field.name === 'name' || field.name === 'customer_name' || field.name === 'full_name') && value.length < 2) return 'Введите не менее двух символов.';
    if (field.name === 'message' && value.length < 10) return 'Сообщение должно содержать не менее 10 символов.';
    if (field.name === 'message' && value.length > 1000) return 'Сократите сообщение до 1000 символов.';
    if (field.name === 'password' && value.length < 8) return 'Пароль должен содержать не менее 8 символов.';
    return '';
  }

  function displayFieldError(field, message) {
    const target = document.getElementById(`${field.id}-error`);
    field.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (target) target.textContent = message;
  }

  function validateFields(form) {
    let valid = true;
    let firstInvalid = null;
    Array.from(form.querySelectorAll('input, textarea, select')).forEach((field) => {
      const error = fieldError(field);
      displayFieldError(field, error);
      if (error) { valid = false; if (!firstInvalid) firstInvalid = field; }
    });
    if (firstInvalid) firstInvalid.focus();
    return valid;
  }

  function bindLiveValidation(form) {
    form.querySelectorAll('input, textarea, select').forEach((field) => {
      const update = () => {
        if (field.getAttribute('aria-invalid') === 'true') displayFieldError(field, fieldError(field));
      };
      field.addEventListener('input', update);
      field.addEventListener('change', update);
    });
  }

  // Обращения из формы контактов сохраняются в таблице contact_messages.
  const contactForm = document.querySelector('#contact-form');
  if (contactForm) {
    bindLiveValidation(contactForm);
    contactForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const status = document.querySelector('#contact-form-status');
      if (!validateFields(contactForm)) { setStatus(status, 'Проверьте поля, отмеченные сообщениями об ошибке.', 'error'); return; }
      const data = Object.fromEntries(new FormData(contactForm).entries());
      delete data.consent;
      const button = contactForm.querySelector('button[type="submit"]');
      button.disabled = true;
      setStatus(status, 'Отправляю обращение на сервер…', 'loading');
      try {
        const result = await apiRequest('/api/contact', { method: 'POST', body: JSON.stringify(data) });
        contactForm.reset();
        setStatus(status, `${result.message} Номер обращения: ${result.id}.`, 'success');
      } catch (error) {
        setStatus(status, `Не удалось сохранить обращение: ${error.message}`, 'error');
      } finally { button.disabled = false; }
    });
  }

  // Корзина остаётся в localStorage до отправки заказа. Итог сервер пересчитывает самостоятельно.
  function initCart() {
    const layout = document.querySelector('#cart-layout');
    if (!layout || layout.dataset.initialized === 'true') return;
    layout.dataset.initialized = 'true';
    const empty = document.querySelector('#cart-empty');
    const items = document.querySelector('#cart-items');
    const count = document.querySelector('#cart-count');
    const subtotalNode = document.querySelector('#cart-subtotal');
    const deliveryNode = document.querySelector('#cart-delivery');
    const totalNode = document.querySelector('#cart-total');
    const hint = document.querySelector('#delivery-hint');
    const note = document.querySelector('#cart-update-status');
    const form = document.querySelector('#checkout-form');
    const status = document.querySelector('#checkout-status');

    function render() {
      const cart = readCart();
      empty.hidden = cart.length > 0;
      layout.hidden = cart.length === 0;
      if (!cart.length) {
        items.replaceChildren(); count.textContent = 'Товары (0)'; subtotalNode.textContent = formatPrice(0);
        deliveryNode.textContent = formatPrice(0); totalNode.textContent = formatPrice(0);
        hint.textContent = 'Добавьте товар, чтобы увидеть стоимость доставки.';
        return;
      }
      items.innerHTML = cart.map((entry) => {
        const product = products.find((item) => item.id === entry.id);
        if (!product) return '';
        return `<article class="cart-item" data-cart-row="${escapeHtml(product.id)}">
          <a class="cart-thumb" href="product.html?id=${encodeURIComponent(product.id)}"><img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.alt)}" width="300" height="320"></a>
          <div class="cart-item-info"><h2><a href="product.html?id=${encodeURIComponent(product.id)}">${escapeHtml(product.name)}</a></h2>
          <p>${escapeHtml(product.category)}, ${escapeHtml(product.volume)}</p><p class="price">${formatPrice(product.price)}</p>
          <div class="cart-row-controls"><label for="qty-${escapeHtml(product.id)}">Количество</label><input id="qty-${escapeHtml(product.id)}" data-cart-quantity="${escapeHtml(product.id)}" type="number" min="1" max="10" step="1" value="${entry.quantity}"><button class="remove-item" type="button" data-remove-item="${escapeHtml(product.id)}">Удалить</button></div></div></article>`;
      }).join('');
      const itemCount = cart.reduce((sum, item) => sum + item.quantity, 0);
      const subtotal = cart.reduce((sum, item) => sum + (products.find((p) => p.id === item.id)?.price || 0) * item.quantity, 0);
      const delivery = subtotal >= FREE_DELIVERY_FROM ? 0 : DELIVERY_PRICE;
      count.textContent = `Товары (${itemCount})`;
      subtotalNode.textContent = formatPrice(subtotal);
      deliveryNode.textContent = delivery ? formatPrice(delivery) : 'Бесплатно';
      totalNode.textContent = formatPrice(subtotal + delivery);
      hint.textContent = delivery ? `До бесплатной доставки осталось ${formatPrice(FREE_DELIVERY_FROM - subtotal)}.` : 'Бесплатная доставка при сумме товаров от 3 000 ₽.';
    }

    items.addEventListener('change', (event) => {
      const input = event.target.closest('[data-cart-quantity]');
      if (!input) return;
      const cart = readCart(); const entry = cart.find((row) => row.id === input.dataset.cartQuantity);
      if (!entry) return;
      entry.quantity = Math.min(10, Math.max(1, Number.parseInt(input.value, 10) || 1));
      writeCart(cart); render(); setStatus(note, 'Количество и сумма заказа обновлены.', 'success');
    });
    items.addEventListener('click', (event) => {
      const button = event.target.closest('[data-remove-item]');
      if (!button) return;
      writeCart(readCart().filter((row) => row.id !== button.dataset.removeItem));
      render(); setStatus(note, 'Товар удалён из корзины.', 'success');
    });
    document.querySelector('#clear-cart')?.addEventListener('click', () => {
      writeCart([]); render(); setStatus(note, 'Корзина очищена.', 'success');
    });
    window.addEventListener('storage', (event) => { if (event.key === CART_KEY) render(); });

    if (form) {
      bindLiveValidation(form);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!validateFields(form)) { setStatus(status, 'Проверьте данные в форме оформления.', 'error'); return; }
        if (!readCart().length) { setStatus(status, 'Сначала добавьте товары в корзину.', 'error'); return; }
        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        setStatus(status, 'Проверяю авторизацию и отправляю заказ…', 'loading');
        try {
          const user = await refreshUser();
          if (!user) throw new Error('Для оформления заказа войдите в личный кабинет.');
          const data = Object.fromEntries(new FormData(form).entries());
          delete data.consent;
          data.items = readCart().map((row) => ({ product_id: row.id, quantity: row.quantity }));
          const order = await apiRequest('/api/orders', { method: 'POST', body: JSON.stringify(data) });
          writeCart([]); render(); form.reset();
          setStatus(status, `Заказ № ${order.id} сохранён в базе данных. Сумма: ${formatPrice(order.total)}. Статус: ${order.status}.`, 'success');
          setStatus(note, 'Заказ успешно создан. История доступна в личном кабинете.', 'success');
        } catch (error) {
          setStatus(status, error.message, 'error');
          if (error.message.includes('войдите в личный кабинет')) {
            const link = document.createElement('a'); link.href = 'account.html'; link.textContent = ' Открыть личный кабинет'; status.append(link);
          }
        } finally { submit.disabled = false; }
      });
    }
    render();
  }

  // Регистрация и вход. Идентификатор сессии хранится только в HttpOnly cookie.
  async function initAccount() {
    const page = document.querySelector('[data-account-page]');
    if (!page) return;
    const guest = document.querySelector('#account-guest');
    const signed = document.querySelector('#account-signed');
    const accountStatus = document.querySelector('#account-status');
    const history = document.querySelector('#order-history');

    async function showUser(user) {
      currentUser = user;
      updateAccountLinks(user);
      guest.hidden = true; signed.hidden = false;
      document.querySelector('#account-user-name').textContent = user.full_name;
      document.querySelector('#account-user-email').textContent = user.email;
      try {
        const orders = await apiRequest('/api/orders');
        if (!orders.length) { history.innerHTML = '<p>Пока заказов нет. Выберите средства в <a href="catalog.html">каталоге</a>.</p>'; return; }
        history.innerHTML = orders.map((order) => `<article class="history-card"><div><strong>Заказ № ${order.id}</strong><span>${new Date(order.created_at).toLocaleString('ru-RU')}</span></div><p>${order.items.map((item) => `${escapeHtml(item.product_name)} — ${item.quantity} шт.`).join('<br>')}</p><p>Сумма: <strong>${formatPrice(order.total)}</strong> · ${escapeHtml(order.status)}</p></article>`).join('');
      } catch (error) { history.textContent = `Не удалось загрузить историю заказов: ${error.message}`; }
    }

    try {
      const user = await apiRequest('/api/auth/me');
      await showUser(user);
    } catch {
      currentUser = null; updateAccountLinks(null); guest.hidden = false; signed.hidden = true;
    }

    const loginForm = document.querySelector('#login-form');
    bindLiveValidation(loginForm);
    loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const status = document.querySelector('#login-status');
      if (!validateFields(loginForm)) { setStatus(status, 'Проверьте e-mail и пароль.', 'error'); return; }
      const button = loginForm.querySelector('button'); button.disabled = true;
      setStatus(status, 'Проверяю данные…', 'loading');
      try {
        const data = Object.fromEntries(new FormData(loginForm).entries());
        const user = await apiRequest('/api/auth/login', { method: 'POST', body: JSON.stringify(data) });
        await showUser(user); setStatus(accountStatus, `Вход выполнен. Здравствуйте, ${user.full_name}!`, 'success');
      } catch (error) { setStatus(status, error.message, 'error'); }
      finally { button.disabled = false; }
    });

    const registerForm = document.querySelector('#register-form');
    bindLiveValidation(registerForm);
    registerForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const status = document.querySelector('#register-status');
      if (!validateFields(registerForm)) { setStatus(status, 'Проверьте поля регистрации.', 'error'); return; }
      const button = registerForm.querySelector('button'); button.disabled = true;
      setStatus(status, 'Создаю аккаунт…', 'loading');
      try {
        const data = Object.fromEntries(new FormData(registerForm).entries());
        const user = await apiRequest('/api/auth/register', { method: 'POST', body: JSON.stringify(data) });
        await showUser(user); setStatus(accountStatus, `Аккаунт создан. Добро пожаловать, ${user.full_name}!`, 'success');
      } catch (error) { setStatus(status, error.message, 'error'); }
      finally { button.disabled = false; }
    });

    document.querySelector('#logout-button')?.addEventListener('click', async () => {
      try { await apiRequest('/api/auth/logout', { method: 'POST' }); }
      catch (error) { setStatus(accountStatus, `Не удалось завершить сеанс: ${error.message}`, 'error'); return; }
      currentUser = null; updateAccountLinks(null); signed.hidden = true; guest.hidden = false;
      setStatus(accountStatus, 'Вы вышли из личного кабинета.', 'success');
    });
  }

  // ПР2: прямой GET-запрос к открытому справочнику Open Beauty Facts.
  function initExternalSearch() {
    const form = document.querySelector('#beauty-api-form');
    if (!form) return;
    const input = document.querySelector('#beauty-query');
    const button = document.querySelector('#beauty-search-button');
    const status = document.querySelector('#api-status');
    const results = document.querySelector('#api-results');
    const errorText = document.querySelector('#beauty-query-error');

    function showResults(list) {
      results.replaceChildren();
      const valid = Array.isArray(list) ? list.filter((item) => item && item.product_name) : [];
      if (!valid.length) { setStatus(status, 'Во внешней базе не найдено заполненных записей. Попробуйте другое название.', 'success'); return; }
      valid.slice(0, 8).forEach((item) => {
        const card = document.createElement('article'); card.className = 'external-product-card';
        const imageUrl = item.image_front_url || item.image_url || '';
        if (imageUrl) {
          const image = document.createElement('img'); image.src = imageUrl; image.alt = `Фотография продукта ${item.product_name}`; image.loading = 'lazy';
          image.addEventListener('error', () => image.remove(), { once: true }); card.append(image);
        }
        const title = document.createElement('h3'); title.textContent = item.product_name; card.append(title);
        if (item.brands) { const p = document.createElement('p'); p.textContent = `Бренд: ${item.brands}`; card.append(p); }
        if (item.quantity) { const p = document.createElement('p'); p.textContent = `Объём/масса: ${item.quantity}`; card.append(p); }
        if (item.ingredients_text) { const p = document.createElement('p'); p.textContent = `Состав: ${item.ingredients_text.slice(0, 150)}${item.ingredients_text.length > 150 ? '…' : ''}`; card.append(p); }
        if (item.code) { const link = document.createElement('a'); link.href = `https://world.openbeautyfacts.org/product/${encodeURIComponent(item.code)}`; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Открыть запись в базе'; card.append(link); }
        results.append(card);
      });
      setStatus(status, `Получено записей: ${Math.min(valid.length, 8)}. Данные загружены из Open Beauty Facts.`, 'success');
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const query = input.value.trim();
      if (!query) { errorText.textContent = 'Введите название продукта для внешнего поиска.'; input.setAttribute('aria-invalid', 'true'); input.focus(); setStatus(status, 'Запрос не отправлен: сначала заполните поле.', 'error'); return; }
      errorText.textContent = ''; input.setAttribute('aria-invalid', 'false');
      const params = new URLSearchParams({ search_terms: query, search_simple: '1', action: 'process', json: '1', page_size: '8', fields: 'code,product_name,brands,quantity,image_front_url,image_url,ingredients_text' });
      const controller = new AbortController(); const timeout = window.setTimeout(() => controller.abort(), 15000);
      button.disabled = true; button.textContent = 'Загрузка…'; results.replaceChildren(); setStatus(status, 'Отправляю GET-запрос к Open Beauty Facts…', 'loading');
      try {
        const response = await fetch(`https://world.openbeautyfacts.org/cgi/search.pl?${params.toString()}`, { method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal });
        if (!response.ok) throw new Error(`Внешний сервис вернул статус ${response.status}.`);
        const data = await response.json();
        if (!Array.isArray(data.products)) throw new Error('В ответе сервиса нет списка товаров.');
        showResults(data.products);
      } catch (error) {
        setStatus(status, error.name === 'AbortError' ? 'Время ожидания ответа истекло. Попробуйте ещё раз.' : 'Не удалось получить данные из внешней базы. Проверьте соединение. Локальный каталог GladSkin продолжает работать.', 'error');
      } finally { window.clearTimeout(timeout); button.disabled = false; button.textContent = 'Найти во внешней базе'; }
    });
    input.addEventListener('input', () => { errorText.textContent = ''; input.setAttribute('aria-invalid', 'false'); });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    await refreshUser();
    await loadProducts();
    initCart();
    await initAccount();
    initExternalSearch();
  });
})();
