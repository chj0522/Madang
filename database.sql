-- 새 Supabase 프로젝트에서 한 번 실행하는 온라인 서점 초기 설정입니다.
begin;

-- 도서 가격은 원 단위의 정수로 저장합니다.
create table public.books (
    id integer generated always as identity primary key,
    title text not null,
    author text not null,
    price integer not null check (price >= 0)
);

-- 주문에는 구매 당시의 제목과 단가를 보관합니다.
create table public.orders (
    id integer generated always as identity primary key,
    user_id uuid not null references auth.users (id),
    book_id integer not null references public.books (id),
    book_title text not null,
    quantity integer not null check (quantity between 1 and 10),
    unit_price integer not null check (unit_price >= 0),
    created_at timestamptz not null default now()
);

create index orders_user_id_idx on public.orders (user_id);

alter table public.books enable row level security;
alter table public.orders enable row level security;

-- 웹 역할의 기본 권한을 회수하고 필요한 조회 권한만 부여합니다.
revoke all privileges on table public.books, public.orders
    from public, anon, authenticated;
grant select on table public.books to anon, authenticated;
grant select on table public.orders to authenticated;

create policy books_read on public.books
    for select to anon, authenticated
    using (true);

create policy orders_read_own on public.orders
    for select to authenticated
    using (user_id = (select auth.uid()));

-- 검증된 주문만 함수 소유자 권한으로 추가하고 생성된 주문 ID를 반환합니다.
create function public.purchase_book(p_book_id integer, p_quantity integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    buyer_id uuid := auth.uid();
    order_id integer;
begin
    if buyer_id is null then
        raise exception '로그인이 필요합니다.' using errcode = '42501';
    end if;

    if p_quantity is null or p_quantity not between 1 and 10 then
        raise exception '수량은 1부터 10까지의 정수여야 합니다.' using errcode = '22023';
    end if;

    -- 도서의 현재 제목과 가격을 읽는 문장에서 주문을 함께 추가합니다.
    insert into public.orders (user_id, book_id, book_title, quantity, unit_price)
    select buyer_id, book.id, book.title, p_quantity, book.price
    from public.books as book
    where book.id = p_book_id
    returning id into order_id;

    if not found then
        raise exception '존재하지 않는 도서입니다.' using errcode = '22023';
    end if;

    return order_id;
end;
$$;

-- 함수의 기본 실행 권한을 회수하고 로그인 역할에만 부여합니다.
revoke all privileges on function public.purchase_book(integer, integer)
    from public, anon, authenticated, service_role;
grant execute on function public.purchase_book(integer, integer) to authenticated;

-- 가상의 도서와 저자입니다.
insert into public.books (title, author, price)
values
    ('달빛 우체국의 마지막 편지', '윤새봄', 14000),
    ('골목 끝 작은 천문대', '서은하', 16500),
    ('종이배가 닿는 계절', '한여울', 12000),
    ('유리숲 지도 제작자', '이도윤', 18000),
    ('느린 기차의 창가에서', '정나루', 13500),
    ('바람을 기록하는 정원', '오하람', 15500);

commit;
