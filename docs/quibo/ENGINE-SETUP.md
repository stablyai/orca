# Engine setup

The Quibo engine keeps projects, tickets, members and goals in a PostgreSQL database, and runs
agents on your computers. The desktop app, a CLI and an MCP server are its clients.

Status: the engine is not published or deployed. You build it from this repository. These steps
were checked by reading the code, not by running them on a clean machine.

In the examples, replace `USER`, `PASSWORD` and other capitals with your own values. Never commit
a real database URL or token.

## Before you start

- A PostgreSQL database for the engine.
- This repository, with its dependencies installed (`pnpm install`).

## Choose how to run it

### macOS service

Build the engine, then install it as a background service (launchd):

```sh
pnpm --filter '@quibo/engine...' build
QUIBO_ENGINE_DSN=postgres://USER:PASSWORD@127.0.0.1:5432/quibo \
  node src/packages/quibo-engine/dist/service/main.js install
node src/packages/quibo-engine/dist/service/main.js status
```

- Settings: `~/Library/Application Support/Quibo Engine/engine.env` (must be mode 600).
- Log: `~/Library/Logs/Quibo Engine/engine.log`.
- `uninstall` removes the service and keeps the database, settings and log.
- `install`, `uninstall` and `status` work on macOS only.

### Container (Linux)

```sh
docker build -f docker/quibo-engine/Dockerfile -t quibo-engine .
docker run --network host -v quibo-engine-data:/data \
  -e QUIBO_ENGINE_DSN=postgres://USER:PASSWORD@127.0.0.1:5432/quibo \
  quibo-engine
```

The engine only listens on a loopback or Tailscale address, so publishing a port with `-p` does
not work. Settings and the token are in `/data/engine.env`. More in
[docker/quibo-engine/README.md](../../docker/quibo-engine/README.md).

## What happens on first start

The engine updates the database schema. If there is no owner yet, it creates one named after your
operating system user, registers this computer as a machine and writes its token to the settings
file as `QUIBO_ENGINE_TOKEN`. Run agents is off after an install or upgrade.

## Settings

| Variable                    | Meaning                                                 | Default     |
| --------------------------- | ------------------------------------------------------- | ----------- |
| `QUIBO_ENGINE_DSN`          | Database URL                                            | required    |
| `QUIBO_ENGINE_CENTRAL_DSN`  | Shared central database, see below                      | off         |
| `QUIBO_ENGINE_HOST`         | Listen address                                          | `127.0.0.1` |
| `QUIBO_ENGINE_PORT`         | Listen port                                             | `7741`      |
| `QUIBO_ENGINE_RUNNER`       | `orca` or `fake`                                        | `orca`      |
| `QUIBO_ENGINE_SECRET_NAMES` | See `src/packages/quibo-engine/src/service/env-file.ts` |             |
| `QUIBO_ENGINE_OPTIONS`      | Extra options, JSON                                     | `{}`        |

## Connect the desktop app

1. Put the token alone in a file only you can read. On macOS:

   ```sh
   (umask 077; sed -n 's/^QUIBO_ENGINE_TOKEN=//p' \
     "$HOME/Library/Application Support/Quibo Engine/engine.env" > "$HOME/.quibo-engine-token")
   ```

2. In the factory plugin settings, set **Engine URL** to `http://127.0.0.1:7741` and
   **Engine token file** to that file.

The Kanban and ticket views then read engine tickets. The status bar shows whether the engine is
connected. Its computer name and "0 to sync" count are fixed placeholder text for now.

## Use the CLI

The CLI is `src/packages/quibo-engine/dist/cli/main.js`.

```sh
export QUIBO_ENGINE_URL=http://127.0.0.1:7741
export QUIBO_ENGINE_TOKEN_FILE="$HOME/.quibo-engine-token"
alias quibo-engine="node $PWD/src/packages/quibo-engine/dist/cli/main.js"

quibo-engine project add "My project" --folder /path/to/project
quibo-engine project list
quibo-engine create "My first ticket" --body "What to do"
quibo-engine list
quibo-engine machines
```

`quibo-engine init --owner NAME --computer NAME` (with `QUIBO_ENGINE_DSN` set) creates the first
owner by hand on an empty database and prints a token. You do not need it if you already started
the service.

## Central database (optional)

To share one organisation between computers, set `QUIBO_ENGINE_CENTRAL_DSN`. `QUIBO_ENGINE_DSN`
then holds a local synced copy.

- The local database must start empty.
- The first start needs the central database to be reachable.
- Create projects and members in the central database, not in the local copy.
- A member login never upgrades the central schema. After updating Quibo, start a computer that
  connects as the database owner first.
