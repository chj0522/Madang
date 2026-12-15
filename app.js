"use strict";

const $ = (selector) => document.querySelector(selector);
const page = document.body.dataset.page;
const directPurchase = page === "buy-now";
const searchForm = $("#book-search");
const searchTitle = $("#search-title");
const bookList = $("#book-list");
const bookStatus = $("#book-status");
const pageStatus = $("#page-status");
const ordersStatus = page === "orders" ? pageStatus : null;
const orderList = $("#order-list");
const authForm = $("#auth-form");
const checkoutButton = $("#checkout-button");
const authButton = authForm?.querySelector("button");
const signOut = $("#sign-out");
const currency = new Intl.NumberFormat("ko-KR");
const orderDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });
const pageSize = 1000;
const cartKey = "madang-cart";
const coverTitles = [
    "달빛 우체국의 마지막 편지", "골목 끝 작은 천문대", "종이배가 닿는 계절",
    "유리숲 지도 제작자", "느린 기차의 창가에서", "바람을 기록하는 정원",
    "쓰러질지언정 무릎꿇지 않는다", "처음 만나는 데이터베이스", "오늘은 Flutter",
    "NoSQL기초", "세계 최고의 축구선수", "바람이 닿는 여름",
];

let client;
let latestRequest = 0;
let latestOrdersRequest = 0;
let currentUserId = null;
let accountRevision = 0;
let authPending = false;
let checkoutPending = false;
let checkoutItems = [];
let checkoutFinished = false;
let cartRevision = 0;

function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = content;
    if (className) node.className = className;
    return node;
}

function won(amount) {
    return currency.format(amount) + "원";
}

function status(node, message, state = "") {
    node.textContent = message;
    node.dataset.state = state;
}

function setStatus(message, state) {
    status(bookStatus, message, state);
    bookList.setAttribute("aria-busy", String(state === "loading"));
}

function createCover(book) {
    const cover = element("div", undefined, "book-cover");
    const coverNumber = coverTitles.indexOf(book.title) + 1;
    if (coverNumber) {
        const image = element("img");
        image.src = "./assets/cover-" + coverNumber + ".webp";
        image.alt = "";
        image.width = 418;
        image.height = 627;
        image.loading = "lazy";
        cover.append(image);
    } else {
        cover.classList.add("cover-fallback");
        cover.append(element("span", book.title));
    }
    return cover;
}

function createBookCard(book) {
    const card = element("li", undefined, "book-card");
    const link = element("a", undefined, "book-link");
    link.href = "./book.html?id=" + book.id;
    link.append(createCover(book), element("h2", book.title));
    card.append(link, element("p", book.author, "book-author"), element("p", won(book.price), "book-price"));
    return card;
}

async function loadBooks(searchTerm) {
    if (!client) return;

    const request = ++latestRequest;
    const cards = document.createDocumentFragment();
    let bookCount = 0;

    // 제목에 포함된 SQL 패턴 문자를 일반 문자로 검색합니다.
    const pattern = searchTerm.replace(/[\\%_]/g, "\\$&").replaceAll("*", "_");
    const hasAsterisk = searchTerm.includes("*");
    const normalizedTerm = searchTerm.toLocaleLowerCase("ko-KR");

    bookList.replaceChildren();
    setStatus("도서를 불러오는 중입니다…", "loading");

    try {
        let offset = 0;
        let total;
        do {
            let query = client.from("books")
                .select("id,title,author,price", { count: "exact" })
                .order("id")
                .range(offset, offset + pageSize - 1);

            if (searchTerm) {
                query = query.ilike("title", "%" + pattern + "%");
            }

            const { data, error, count } = await query;
            if (request !== latestRequest) return;
            if (error) throw error;

            for (const book of data) {
                // PostgREST는 별표를 와일드카드로 해석하므로 후보의 실제 제목도 확인합니다.
                if (hasAsterisk && !book.title.toLocaleLowerCase("ko-KR").includes(normalizedTerm)) {
                    continue;
                }

                cards.append(createBookCard(book));
                bookCount += 1;
            }

            offset += data.length;
            total = data.length ? count : offset;
        } while (offset < total);

        bookList.replaceChildren(cards);
        if (bookCount === 0) {
            setStatus(searchTerm ? "검색 결과가 없습니다." : "등록된 도서가 없습니다.", "empty");
            return;
        }

        setStatus("도서 " + currency.format(bookCount) + "권", "ready");
    } catch (error) {
        if (request !== latestRequest) return;
        console.error("도서 조회 실패", error);
        setStatus("도서를 불러오지 못했습니다. 연결 설정을 확인한 뒤 다시 검색해 주세요.", "error");
    }
}

function createOrderItem(order) {
    const item = element("li", undefined, "order-row");
    const cover = createCover({ title: order.book_title });
    cover.setAttribute("aria-hidden", "true");
    const summary = element("div", undefined, "order-summary");
    const title = document.createElement("strong");
    title.textContent = order.book_title;

    const details = document.createElement("p");
    const unitPrice = currency.format(order.unit_price) + "원";
    const total = currency.format(order.unit_price * order.quantity) + "원";
    details.textContent = `수량 ${order.quantity}권 · 단가 ${unitPrice} · 주문 금액 ${total}`;

    const date = document.createElement("time");
    date.dateTime = order.created_at;
    date.textContent = orderDate.format(new Date(order.created_at));
    summary.append(title, details, date);
    item.append(cover, summary);
    return item;
}

function setOrdersStatus(message, state = "") {
    ordersStatus.textContent = message;
    ordersStatus.dataset.state = state;
    orderList.setAttribute("aria-busy", String(state === "loading"));
}

async function loadOrders() {
    const userId = currentUserId;
    if (!userId) return;

    const request = ++latestOrdersRequest;
    const items = document.createDocumentFragment();
    setOrdersStatus("주문 내역을 불러오는 중입니다…", "loading");

    try {
        let offset = 0;
        let total;
        do {
            const { data, error, count } = await client.from("orders")
                .select("book_title,quantity,unit_price,created_at", { count: "exact" })
                .eq("user_id", userId)
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(offset, offset + pageSize - 1);
            if (request !== latestOrdersRequest) return;
            if (error) throw error;

            for (const order of data) {
                items.append(createOrderItem(order));
            }
            offset += data.length;
            total = data.length ? count : offset;
        } while (offset < total);

        orderList.replaceChildren(items);
        setOrdersStatus(offset ? "" : "주문 내역이 없습니다.");
    } catch (error) {
        if (request !== latestOrdersRequest) return;
        console.error("주문 조회 실패", error);
        setOrdersStatus("주문 내역을 불러오지 못했습니다.", "error");
    }
}

const authErrorMessages = new Map([
    ["invalid_credentials", "이메일 또는 비밀번호를 확인해 주세요."],
    ["email_not_confirmed", "받은 메일에서 이메일 주소를 확인한 뒤 로그인해 주세요."],
    ["user_already_exists", "이미 가입된 이메일입니다. 로그인해 주세요."],
    ["email_exists", "이미 가입된 이메일입니다. 로그인해 주세요."],
    ["weak_password", "비밀번호가 보안 요건을 충족하지 않습니다. 더 강한 비밀번호를 입력해 주세요."],
    ["over_request_rate_limit", "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요."],
    ["over_email_send_rate_limit", "이메일 발송 한도에 도달했습니다. 잠시 후 다시 시도해 주세요."],
]);

function validQuantity(quantity) {
    return Number.isInteger(quantity) && quantity >= 1 && quantity <= 10;
}

function validBookId(id) {
    return Number.isInteger(id) && id >= 1 && id <= 2147483647;
}

async function fetchBook(id) {
    const { data, error } = await client.from("books")
        .select("id,title,author,price").eq("id", id).maybeSingle();
    if (error) throw error;
    return data;
}

function readCart() {
    const entries = JSON.parse(sessionStorage.getItem(cartKey) || "{}");
    return new Map(Object.entries(entries).map(([id, quantity]) => [Number(id), quantity])
        .filter(([id, quantity]) => Number.isSafeInteger(id) && id > 0 && validQuantity(quantity)));
}

function saveCart(cart) {
    sessionStorage.setItem(cartKey, JSON.stringify(Object.fromEntries(cart)));
}

function quantityField(quantity, title) {
    const input = element("input");
    input.type = "number";
    input.min = "1";
    input.max = "10";
    input.step = "1";
    input.required = true;
    input.value = quantity;
    const label = element("label", "수량", "quantity-field");
    label.append(input);
    input.setAttribute("aria-label", title + " 수량");
    return { label, input };
}

async function loadBookDetail() {
    const id = Number(new URLSearchParams(location.search).get("id"));
    if (!validBookId(id)) {
        status(pageStatus, "올바른 도서 번호가 아닙니다.", "error");
        return;
    }

    status(pageStatus, "도서를 불러오는 중입니다…");
    try {
        const book = await fetchBook(id);
        if (!book) {
            status(pageStatus, "해당 도서를 찾을 수 없습니다.");
            return;
        }

        const details = element("div");
        const form = element("form", undefined, "purchase-form");
        const { label, input } = quantityField(1, book.title);
        const add = element("button", "장바구니 담기", "secondary-button");
        add.type = "submit";
        const buy = element("button", "바로 구매");
        buy.type = "submit";
        form.append(label, add, buy);
        form.addEventListener("submit", (event) => {
            event.preventDefault();
            const quantity = input.valueAsNumber;
            if (!validQuantity(quantity)) return;
            if (event.submitter === buy) {
                location.assign(`./buy-now.html?id=${id}&quantity=${quantity}`);
                return;
            }
            try {
                const cart = readCart();
                const total = (cart.get(id) ?? 0) + quantity;
                if (!validQuantity(total)) {
                    status(pageStatus, "같은 도서는 장바구니에 최대 10권까지 담을 수 있습니다.", "error");
                    return;
                }
                cart.set(id, total);
                saveCart(cart);
                status(pageStatus, "장바구니에 담았습니다.");
            } catch {
                status(pageStatus, "장바구니에 저장하지 못했습니다.", "error");
            }
        });
        const heading = $("#book-heading");
        heading.textContent = book.title;
        document.title = book.title + " | 마당서점";
        details.className = "detail-copy";
        details.append(heading, element("p", book.author, "book-author"), element("p", won(book.price), "book-price"), form);
        $("#book-detail").append(createCover(book), details);
        status(pageStatus, "");
    } catch {
        status(pageStatus, "도서 정보를 불러오지 못했습니다.", "error");
    }
}

async function loadDirectPurchase() {
    const params = new URLSearchParams(location.search);
    const id = Number(params.get("id"));
    const quantity = Number(params.get("quantity"));
    if (!validBookId(id) || !validQuantity(quantity)) {
        status(pageStatus, "도서 상세에서 수량을 1~10권으로 선택해 주세요.", "error");
        return;
    }

    status(pageStatus, "도서 정보를 불러오는 중입니다…");
    try {
        const book = await fetchBook(id);
        if (!book) {
            status(pageStatus, "해당 도서를 찾을 수 없습니다.", "error");
            return;
        }

        $("#cart-list").append(createCartItem(id, book, quantity));
        $("#cart-total").textContent = "예상 합계 " + won(book.price * quantity);
        $("#checkout-login").href = `./login.html?next=buy-now&id=${id}&quantity=${quantity}`;
        checkoutItems = [{ book, quantity }];
        updateCheckoutControls();
        status(pageStatus, currentUserId ? "" : "바로 구매하려면 로그인해 주세요.");
    } catch (error) {
        console.error("바로 구매 도서 조회 실패", error);
        status(pageStatus, "도서 정보를 불러오지 못했습니다.", "error");
    }
}

function updateCheckoutControls() {
    if (!checkoutButton) return;
    checkoutButton.disabled = !currentUserId || checkoutPending || checkoutFinished || !checkoutItems.length;
    $("#checkout-login").hidden = Boolean(currentUserId) || !checkoutItems.length;
}

function createCartItem(id, book, quantity) {
    const row = element("li", undefined, "cart-row");
    const details = element("div", undefined, "cart-item-description");
    if (book) {
        const link = element("a", book.title);
        link.href = "./book.html?id=" + id;
        link.className = "cart-book-link";
        link.prepend(createCover(book));
        details.append(link, element("p", won(book.price) + " × " + quantity + "권 · " + won(book.price * quantity)));
    } else {
        details.append(element("p", "현재 조회할 수 없는 도서"));
    }
    row.append(details);

    if (page === "cart") {
        const controls = element("div", undefined, "purchase-form");
        const { label, input } = quantityField(quantity, book?.title ?? "도서");
        const remove = element("button", "삭제", "secondary-button");
        input.addEventListener("change", () => {
            if (!input.reportValidity() || !validQuantity(input.valueAsNumber)) return;
            editCart(id, input.valueAsNumber);
        });
        remove.addEventListener("click", () => editCart(id, null));
        controls.append(label, remove);
        row.append(controls);
    }
    return row;
}

function editCart(id, quantity) {
    try {
        const cart = readCart();
        if (quantity === null) cart.delete(id);
        else cart.set(id, quantity);
        saveCart(cart);
        void loadCart();
    } catch {
        status(pageStatus, "장바구니를 변경하지 못했습니다.", "error");
    }
}

async function loadCart(keepStatus = false) {
    const revision = ++cartRevision;
    const list = $("#cart-list");
    const total = $("#cart-total");
    const checkoutLink = $("#checkout-link");
    checkoutItems = [];
    if (checkoutLink) checkoutLink.hidden = true;
    updateCheckoutControls();
    list.replaceChildren();
    total.textContent = "";
    if (!keepStatus) status(pageStatus, "장바구니를 확인하는 중입니다…");

    try {
        const cart = readCart();
        if (!cart.size) {
            if (!keepStatus) status(pageStatus, "장바구니가 비어 있습니다.");
            return;
        }
        const { data, error } = await client.from("books")
            .select("id,title,price").in("id", [...cart.keys()]);
        if (revision !== cartRevision) return;
        if (error) throw error;
        const books = new Map(data.map((book) => [book.id, book]));
        let sum = 0;
        const items = [];
        for (const [id, quantity] of cart) {
            const book = books.get(id);
            list.append(createCartItem(id, book, quantity));
            if (!book) continue;
            items.push({ book, quantity });
            sum += book.price * quantity;
        }
        total.textContent = "예상 합계 " + won(sum);
        const available = items.length === cart.size;
        if (checkoutLink) checkoutLink.hidden = !available;
        if (available) checkoutItems = items;
        updateCheckoutControls();
        if (!keepStatus) {
            const message = !available ? "조회할 수 없는 도서를 장바구니에서 삭제해 주세요." :
                page === "checkout" && !currentUserId ? "모의 구매를 하려면 로그인해 주세요." : "";
            status(pageStatus, message);
        }
    } catch (error) {
        if (revision !== cartRevision) return;
        console.error("장바구니 조회 실패", error);
        if (!keepStatus) status(pageStatus, "장바구니를 불러오지 못했습니다.", "error");
    }
}

async function submitCheckout() {
    if (checkoutButton.disabled) return;
    const revision = accountRevision;
    const items = checkoutItems;
    const receipt = items.map(({ book, quantity }) => book.title + " × " + quantity + "권");
    const total = items.reduce((sum, { book, quantity }) => sum + book.price * quantity, 0);
    if (!window.confirm([...receipt, "예상 합계 " + won(total), "", "모의 구매를 진행할까요?"].join("\n"))) return;
    if (revision !== accountRevision || !currentUserId) return;

    checkoutPending = true;
    updateCheckoutControls();
    status(pageStatus, "모의 구매를 처리하는 중입니다…");
    let purchased = 0;
    try {
        const cart = directPurchase ? null : readCart();
        for (const { book, quantity } of items) {
            if (revision !== accountRevision) return;
            const { error } = await client.rpc("purchase_book", { p_book_id: book.id, p_quantity: quantity });
            if (error) throw error;

            purchased++;
            if (cart) {
                cart.delete(book.id);
                saveCart(cart);
            } else {
                checkoutItems = [];
            }
        }
        if (revision !== accountRevision) return;
        checkoutFinished = true;
        $("#checkout-orders").hidden = false;
        status(pageStatus, "모의 구매가 완료되었습니다");
    } catch (error) {
        console.error("모의 구매 처리 실패", error);
        if (revision !== accountRevision) return;
        const message = purchased ? purchased + "개 도서의 주문이 완료되었습니다. 남은 도서는 장바구니와 주문 내역에서 확인해 주세요." :
            "모의 구매를 완료하지 못했습니다. 다시 시도하기 전에 주문 내역을 확인해 주세요.";
        $("#checkout-orders").hidden = false;
        status(pageStatus, message, "error");
    } finally {
        checkoutPending = false;
        if (directPurchase) updateCheckoutControls();
        else await loadCart(revision === accountRevision);
    }
}

function returnPage() {
    const params = new URLSearchParams(location.search);
    const next = params.get("next");
    const id = Number(params.get("id"));
    const quantity = Number(params.get("quantity"));
    if (next === "buy-now" && validBookId(id) && validQuantity(quantity)) {
        return `./buy-now.html?id=${id}&quantity=${quantity}`;
    }
    return next === "checkout" || next === "orders" ? "./" + next + ".html" : "./index.html";
}

function showSession(session) {
    const user = session?.user;
    $("#member").hidden = !user;
    $("#member-email").textContent = user?.email ?? "";
    for (const link of document.querySelectorAll("[data-guest]")) link.hidden = Boolean(user);
    if (authForm) {
        authForm.hidden = Boolean(user);
        authButton.disabled = Boolean(user) || authPending;
        if (user && !authPending) status(pageStatus, "이미 로그인되어 있습니다.");
    }
    if ((user?.id ?? null) === currentUserId && accountRevision) return;

    currentUserId = user?.id ?? null;
    const revision = ++accountRevision;
    if (page === "orders") {
        latestOrdersRequest++;
        orderList.replaceChildren();
        $("#orders-login").hidden = Boolean(user);
        setOrdersStatus(user ? "주문 내역을 불러오는 중입니다…" : "주문 내역을 보려면 로그인해 주세요.");
        if (user) setTimeout(() => {
            if (revision === accountRevision) void loadOrders();
        }, 0);
    }
    if (checkoutButton) {
        if (checkoutFinished || checkoutPending) status(pageStatus, "");
        checkoutFinished = false;
        $("#checkout-orders").hidden = true;
        updateCheckoutControls();
        if (checkoutItems.length) status(pageStatus, user ? "" : "모의 구매를 하려면 로그인해 주세요.");
    }
}

authForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!client || authButton.disabled) return;
    const joining = page === "signup";
    const password = $("#auth-password");
    const credentials = { email: $("#auth-email").value.trim(), password: password.value };
    password.value = "";
    authPending = true;
    authButton.disabled = true;
    status(pageStatus, "요청을 처리하는 중입니다…");
    try {
        const { data, error } = joining ? await client.auth.signUp(credentials) : await client.auth.signInWithPassword(credentials);
        if (error) throw error;
        if (joining && !data.session) {
            status(pageStatus, "받은 메일에서 이메일 주소를 확인한 뒤 로그인해 주세요.");
            return;
        }
        status(pageStatus, joining ? "회원가입이 완료되어 로그인했습니다." : "로그인했습니다.");
        location.assign(returnPage());
    } catch (error) {
        status(pageStatus, authErrorMessages.get(error?.code) ?? "요청에 실패했습니다. 잠시 후 다시 시도해 주세요.", "error");
    } finally {
        authPending = false;
        authButton.disabled = Boolean(currentUserId);
    }
});

signOut.addEventListener("click", async () => {
    signOut.disabled = true;
    try {
        const { error } = await client.auth.signOut({ scope: "local" });
        if (error) throw error;
        status($("#session-status"), "로그아웃했습니다.");
    } catch {
        status($("#session-status"), "로그아웃을 완료하지 못했습니다.", "error");
    } finally {
        signOut.disabled = false;
    }
});

function initialize() {
    const config = window.BOOKSTORE_CONFIG;
    try {
        if (!window.supabase?.createClient || !config || config.projectUrl.includes("YOUR_PROJECT_REF") ||
            !config.publishableKey.startsWith("sb_publishable_")) {
            throw new Error("Supabase 설정을 확인해 주세요.");
        }
        client = window.supabase.createClient(config.projectUrl, config.publishableKey);
    } catch {
        const message = "Supabase 연결 설정과 네트워크를 확인해 주세요.";
        if (page === "home") setStatus(message, "error");
        else status(pageStatus, message, "error");
        return;
    }

    client.auth.onAuthStateChange((_event, session) => showSession(session));
    if (authForm && returnPage() !== "./index.html") {
        $("#alternate-auth").search = location.search;
    }
    if (page === "home") {
        searchForm.addEventListener("submit", (event) => {
            event.preventDefault();
            void loadBooks(searchTitle.value.trim());
        });
        void loadBooks("");
    }
    if (page === "book") void loadBookDetail();
    if (page === "cart" || page === "checkout") void loadCart();
    if (directPurchase) void loadDirectPurchase();
    checkoutButton?.addEventListener("click", () => void submitCheckout());
}

initialize();
