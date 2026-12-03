-- Food at Home: shared kitchen inventory for one household.

create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default upper(substr(md5(gen_random_uuid()::text), 1, 6)),
  ai boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  n jsonb not null default '{}'::jsonb,
  loc text not null default 'fridge' check (loc in ('fridge','freezer','pantry','house')),
  cat text not null default 'other',
  bought date,
  exp date,
  low boolean not null default false,
  qty integer not null default 1,
  created_at timestamptz not null default now()
);

create table if not exists public.shop (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null,
  done boolean not null default false,
  loc text check (loc is null or loc in ('fridge','freezer','pantry','house')),
  created_at timestamptz not null default now()
);

create index if not exists items_household_idx on public.items(household_id);
create index if not exists shop_household_idx on public.shop(household_id);

-- The caller's household, read without tripping RLS on members.
create or replace function public.my_household()
returns uuid language sql stable security definer set search_path = public as $$
  select household_id from public.members where user_id = auth.uid()
$$;

alter table public.households enable row level security;
alter table public.members enable row level security;
alter table public.items enable row level security;
alter table public.shop enable row level security;

drop policy if exists "own household" on public.households;
create policy "own household" on public.households for select to authenticated
  using (id = public.my_household());

drop policy if exists "household members" on public.members;
create policy "household members" on public.members for select to authenticated
  using (household_id = public.my_household());

drop policy if exists "items of my household" on public.items;
create policy "items of my household" on public.items for all to authenticated
  using (household_id = public.my_household())
  with check (household_id = public.my_household());

drop policy if exists "shop of my household" on public.shop;
create policy "shop of my household" on public.shop for all to authenticated
  using (household_id = public.my_household())
  with check (household_id = public.my_household());

-- Households are created and joined only through these functions.
revoke insert, update, delete on public.households from anon, authenticated;
revoke insert, update, delete on public.members from anon, authenticated;

create or replace function public.create_household()
returns public.households language plpgsql security definer set search_path = public as $$
declare h public.households;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    select * into h from public.households where id = public.my_household();
    return h;
  end if;
  -- The very first household is the owner's: only it may use the receipt reader.
  insert into public.households (ai) values (not exists (select 1 from public.households))
  returning * into h;
  insert into public.members (user_id, household_id) values (auth.uid(), h.id);
  return h;
end $$;

create or replace function public.join_household(join_code text)
returns public.households language plpgsql security definer set search_path = public as $$
declare h public.households;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into h from public.households where code = upper(trim(join_code));
  if h.id is null then raise exception 'bad code'; end if;
  insert into public.members (user_id, household_id) values (auth.uid(), h.id)
  on conflict (user_id) do update set household_id = excluded.household_id;
  return h;
end $$;

revoke all on function public.create_household() from public, anon;
revoke all on function public.join_household(text) from public, anon;
revoke all on function public.my_household() from public, anon;
grant execute on function public.create_household() to authenticated;
grant execute on function public.join_household(text) to authenticated;
grant execute on function public.my_household() to authenticated;

grant select on public.households, public.members to authenticated;
grant select, insert, update, delete on public.items, public.shop to authenticated;

-- Live updates between phones.
do $$ begin
  alter publication supabase_realtime add table public.items;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.shop;
exception when duplicate_object then null; end $$;
