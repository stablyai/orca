# Back up and restore the engine database

Each organization is one Postgres database. Member logins are Postgres roles, and roles belong to
the whole server, not to one database. So a backup needs two things:

| What                     | Tool                        | Holds                                               |
| ------------------------ | --------------------------- | --------------------------------------------------- |
| Roles                    | `pg_dumpall --globals-only` | member logins and their password hashes             |
| Each organization's data | `pg_dump`                   | tables, data, row-level security, grants, functions |

A `pg_dump` on its own is not enough: without the roles, member logins do not exist on the new server.

The commands below were rehearsed on Postgres 17 (Homebrew, macOS), with password (`scram-sha-256`)
connections over TCP, two organizations (`acme`, `globex`) and owner, admin and member logins.
The old server was on port 55461 and the new one on 55462. `$PGBIN` was `/opt/homebrew/bin`, `$S`
a temporary folder, and `PGPASSFILE` held the superuser passwords.

## 1. Back up

Stop the engine first so nothing changes while the two tools run one after the other.

```sh
mkdir -p -m 700 $S/backup
umask 077
$PGBIN/pg_dumpall -h 127.0.0.1 -p 55461 -U postgres --globals-only -f $S/backup/globals.sql
for db in acme globex; do
  $PGBIN/pg_dump -h 127.0.0.1 -p 55461 -U postgres -Fc -f $S/backup/$db.dump $db
done
```

Run these as a superuser: only a superuser can read password hashes. Keep the files private. They
contain your data and those hashes.

Also keep a copy of each engine's env file and token file. They are not in the database. The default
env file is `~/Library/Application Support/Quibo Engine/engine.env`.

## 2. Restore into a new server

Create an empty server with the **same superuser name** as the old one, then start it:

```sh
$PGBIN/initdb -D $S/b -U postgres --auth=scram-sha-256 --pwfile=$S/superpw -E UTF8
$PGBIN/pg_ctl -D $S/b -l $S/b.log -o "-p 55462 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -w start
```

Restore the roles first, then each database:

```sh
$PGBIN/psql -X -q -h 127.0.0.1 -p 55462 -U postgres -d postgres -f $S/backup/globals.sql
for db in acme globex; do
  $PGBIN/pg_restore -h 127.0.0.1 -p 55462 -U postgres -d postgres --create --exit-on-error $S/backup/$db.dump
done
```

Keep `--create`. It restores the database-level grants: PUBLIC has no `CONNECT` or `TEMPORARY`, and
each member login has `CONNECT`. Restoring into a database you created yourself exits with no error
and silently loses them. See [Repair database grants](#repair-database-grants).

Restore the roles even if you think you do not need them. Without them `pg_restore` reports errors
such as `role "..." does not exist` and leaves the database half restored: drop it, load
`globals.sql`, and restore again.

- `ERROR: role "postgres" already exists` is expected. Any other error is not.
- `globals.sql` also sets the superuser's password to the **old** server's password.
- Member passwords do not change.

## 3. Check it

Role names and password hashes should match. Run this before anyone changes logins:

```sh
Q="select rolname, md5(rolpassword) from pg_authid where rolname like 'quibo%' order by 1"
for p in 55461 55462; do $PGBIN/psql -X -At -h 127.0.0.1 -p $p -U postgres -d postgres -c "$Q" > $S/roles-$p.txt; done
diff $S/roles-55461.txt $S/roles-55462.txt
```

PUBLIC must not be able to connect to, or create temporary tables in, any organization database:

```sh
for db in acme globex; do
  $PGBIN/psql -X -At -h 127.0.0.1 -p 55462 -U postgres -d $db \
    -c "select has_database_privilege('public', current_database(), 'connect'), has_database_privilege('public', current_database(), 'temp')"
done
# f|f for each. A t means the database grants were lost.
```

Sign in with a member's login (`$LOGIN` and `$PASSWORD`, here a member of `globex`):

```sh
PGPASSWORD="$PASSWORD" $PGBIN/psql -X -At -h 127.0.0.1 -p 55462 -U "$LOGIN" -d globex -c "select quibo_role(), count(*) from tickets"
# member|2
PGPASSWORD="$PASSWORD" $PGBIN/psql -X -At -h 127.0.0.1 -p 55462 -U "$LOGIN" -d acme -c "select count(*) from tickets"
# ERROR:  permission denied for table tickets
```

### Repair database grants

Run this in every organization database that was restored without `--create` (or copied some other
way), as the database owner or a superuser. Any other role only gets a warning and nothing changes.
Running it again is harmless. Starting the engine or running `quibo-engine init` does **not** repair
this, because the migration that set the grants has already run.

```sh
cat > $S/repair.sql <<'SQL'
SELECT format('REVOKE CONNECT, TEMPORARY ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), l.login)
  FROM member_logins l JOIN pg_roles r ON r.rolname = l.login \gexec
SQL
$PGBIN/psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 55462 -U postgres -d acme -f $S/repair.sql
```

## 4. Point the engine at the new server

Change the host and port in `QUIBO_ENGINE_DSN` in the env file, keep the file at mode `600`, and
start the engine. Old tokens keep working. In the rehearsal the engine was run from
`src/packages/quibo-engine`:

```sh
node dist/service/main.js run --env-file $S/svc-globex/engine.env
QUIBO_ENGINE_URL=http://127.0.0.1:55482 QUIBO_ENGINE_TOKEN_FILE=$S/token-globex.raw node dist/cli/main.js project list
```

## What the rehearsal covered

Right after the restore, both servers matched on database owners, every table's rows, role
password hashes and memberships, row-level security policies, table and function grants, and what
each of the six logins could see and change. On the new server the engine then created a ticket, a
comment and a new login, and removing a member disabled their restored login.

A second rehearsal with all migrations up to 0020 (one organization, `acme`, owned by a non-superuser
with `CREATEROLE`, two member logins) compared policies, table and function grants, database grants
and role hashes. They were identical after the restore above, and after a restore without `--create`
followed by the repair. On both restored servers the database owner could still revoke a login and
create a new one.

Not rehearsed: managed (hosted) Postgres, a different Postgres major version or superuser name, a
local synced copy (`QUIBO_ENGINE_CENTRAL_DSN`), the installed launchd service, Linux and Windows.
