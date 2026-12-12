---
name: orca-compose-worktree-stack
description: >-
  Run a Docker Compose development stack per local Orca worktree. Use when
  agents need separate databases for migrations, seeds or tests.
---

# Docker Compose per worktree

Use Orca's existing setup and archive hooks to give each local worktree its
own Compose project. An agent can run a migration in worktree A while tests in
worktree B keep using their original schema and data.

## Give each stack its own resources

Save this minimal example as `compose.yaml` in the worktree root. Adapt an
existing file if the repository already has one.

```yaml
services:
  db:
    image: postgres:16
    environment:
      POSTGRES_PASSWORD: dev-only
    healthcheck:
      test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']
      interval: 2s
      timeout: 3s
      retries: 30
    ports:
      - target: 5432
        published: '0'
        host_ip: 127.0.0.1
    volumes:
      - db-data:/var/lib/postgresql/data

volumes:
  db-data:
```

`COMPOSE_PROJECT_NAME` scopes the network, containers and `db-data` volume.
Leave volume names project-scoped. Explicit `name:` and `external:` volumes
can share data across projects. Host port `0` asks Docker for a free port.
Services inside the stack can reach PostgreSQL at `db:5432`.

## Wire the Orca hooks

Commit these keys in the base revision's `orca.yaml`, then keep that file in
both the primary checkout and every linked worktree. Setup reads the linked
worktree's revision, while removal reads the primary checkout's repository
configuration. In **Settings → Repository**, select **orca.yaml only** for
this recipe. Without a saved command-source choice, a local hook takes
precedence for that command. **Run both** can mask a failed Compose teardown
if the subsequent local archive command succeeds. Both hooks run in the
worktree root. For CLI removal, use `--run-hooks` to run the archive hook.

```yaml
scripts:
  setup: bash ./compose-worktree.sh up
  archive: bash ./compose-worktree.sh down
setupAgentStartupPolicy: wait-for-setup
```

Enable setup when creating the worktree. In the CLI, pass `--setup run` to
run it even when the repository defaults to skipping setup.

With `wait-for-setup`, a failed setup blocks terminal agent startup. A
structured chat can start after a setup failure or when its 60-second wait
expires. Compose can continue waiting for PostgreSQL for up to 90 seconds.
Before running migrations or tests, confirm setup succeeded, source
`.orca-compose.env` and check that `docker compose -p "$COMPOSE_PROJECT_NAME" ps`
shows `db` as healthy. If setup fails, read the Setup terminal, fix the cause
and rerun `bash ./compose-worktree.sh up`. After it succeeds, launch the
terminal agent again if setup failure skipped its startup.

Commit `compose.yaml`, `orca.yaml` and `compose-worktree.sh` in the base
revision so setup can find them in a newly created linked worktree. Save this
as `compose-worktree.sh`. The project name is derived from the
physical worktree path so same-named worktrees in different repositories get
different stacks. Keep the path and Docker context stable across setup and
archive. This example assumes Git, Bash and a Docker Compose plugin that
supports `up --wait`. Adapt the hooks for your runner if using native Windows.

```bash
set -eu

worktree=$(pwd -P)
suffix=$(printf '%s' "$worktree" | git hash-object --stdin)
export COMPOSE_PROJECT_NAME="orca-$suffix"

case "${1:-}" in
  up)
    docker compose up -d --wait --wait-timeout 90
    endpoint=$(docker compose port db 5432)
    port=${endpoint##*:}
    case "$port" in
      ''|0|*[!0-9]*) printf 'Unexpected DB endpoint: %s\n' "$endpoint" >&2; exit 1 ;;
    esac
    printf 'COMPOSE_PROJECT_NAME=%s\nDB_HOST_PORT=%s\n' "$COMPOSE_PROJECT_NAME" "$port" > .orca-compose.env
    ;;
  down)
    docker compose -p "$COMPOSE_PROJECT_NAME" down -v --remove-orphans
    rm -f .orca-compose.env
    ;;
  *) printf 'Usage: bash ./compose-worktree.sh up|down\n' >&2; exit 2 ;;
esac
```

Gitignore `.orca-compose.env`. Source it from the worktree root before running
host-side migrations or tests, then connect to `127.0.0.1:$DB_HOST_PORT`.
After recreating `db`, run `bash ./compose-worktree.sh up` to refresh the saved
port and source `.orca-compose.env` again before connecting. Docker may assign
a different host port to the replacement container.
Keep credentials in your normal local configuration. Archiving deletes the
project's database volume. Use `down` without `-v` in the archive script if
you intend to retain that data.

## Verify and recover

```bash
. ./.orca-compose.env
docker compose -p "$COMPOSE_PROJECT_NAME" ps
docker compose -p "$COMPOSE_PROJECT_NAME" port db 5432
docker volume ls --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
```

Run the checks in two worktrees. Expect distinct project names, host ports and
volume names. Apply a migration in A and query B to confirm it did not inherit
A's schema. Archive A, then check that B still answers queries.

- If startup reports a port conflict, inspect `docker compose config` for
  fixed published ports in overrides. Set them to `0` or allocate unique ports.
- If PostgreSQL stays unhealthy, inspect `docker compose logs db` with the same
  project name. Check the volume's project label and data before resetting it.
- If a worktree was moved or removed before cleanup, look up its original
  project name in the generated env file or Docker labels. Verify ownership,
  then run `docker compose -p <original-project> down -v --remove-orphans`
  with the same Compose file.
