# Quibo

Quibo is a desktop app for running a software factory: its tickets, its messages and its agent workers, next to the terminals the workers run in.

Quibo is a fork of [Orca](https://github.com/stablyai/orca) by stablyai, an Electron app licensed under MIT. The worktrees, terminals and editor come from Orca. Quibo adds a bundled "Quibo Factory" plugin on top.

The factory itself (its engine, database and ticket tools) is a separate system and is not part of this repository. Without one, you can still explore the Kanban and Inbox panels with the built-in sample data.

## What you get

- **Kanban**: tickets as cards, with search, filters and a ticket detail view.
- **Inbox**: threaded messages, with compose and reply.
- **Workers**: agent sessions running in the app or in [Herdr](docs/quibo/ARCHITECTURE.md) panes, with pause, resume and stop.
- **Health, Projects, Agents and Panels**: engine status, project switching, agent definitions and your own [custom panels](docs/quibo/PANEL-CONTRACT.md).
- **Notifications** for escalations, specs to review and blocked work, with quiet hours.
- **Diff comments** that you can send to a factory agent.

## How it fits together

```mermaid
flowchart LR
  subgraph app["Quibo app (Orca fork)"]
    face["Worktrees, terminals, editor"]
    plugin["Quibo Factory plugin"]
    core["@quibo/core"]
    plugin --> core
  end

  subgraph factory["Your factory (not in this repo)"]
    db[("Postgres")]
    mcp["Engine MCP server"]
  end

  core -->|"reads"| db
  core -->|"sends messages"| mcp
  plugin -->|"controls"| workers["Agent workers: app terminals or Herdr"]
```

The plugin reads the factory database with a read-only reader and sends messages only through the engine's MCP server. More detail is in [ARCHITECTURE.md](docs/quibo/ARCHITECTURE.md).

## Quickstart

Quibo has no download: you build it from source on your own machine. Follow [docs/quibo/LOCAL-INSTALL.md](https://github.com/omarjesusperezortiz/quibo/blob/main/docs/quibo/LOCAL-INSTALL.md) for macOS and Linux.

> [!WARNING]
> Quibo shares its profile folders with Orca (`orca` in the app data directory, and `~/.orca`). If you use Orca, back these up and do not run both apps at once.

### Building Quibo locally

A build also needs Rust/cargo and the mobile package's dependencies: run `pnpm -C mobile install --frozen-lockfile` after the root `pnpm install`.

To try it in development, use Node.js 24 and pnpm, then:

```bash
git clone https://github.com/omarjesusperezortiz/quibo.git
cd quibo
pnpm install --frozen-lockfile
pnpm -C mobile install --frozen-lockfile
pnpm dev
```

To see the panels without a factory, turn on **Sample data** in the Quibo Factory plugin settings.

## Documentation

| Topic                          | Document                                                |
| ------------------------------ | ------------------------------------------------------- |
| Architecture                   | [ARCHITECTURE.md](docs/quibo/ARCHITECTURE.md)           |
| Custom panels                  | [PANEL-CONTRACT.md](docs/quibo/PANEL-CONTRACT.md)       |
| Agent definitions              | [AGENT-DEFINITIONS.md](docs/quibo/AGENT-DEFINITIONS.md) |
| Factory MCP server (read-only) | [FACTORY-MCP.md](docs/quibo/FACTORY-MCP.md)             |
| Terminal daemon                | [DAEMON.md](docs/quibo/DAEMON.md)                       |
| Git remotes and branches       | [GIT.md](docs/quibo/GIT.md)                             |
| Syncing with Orca              | [UPSTREAM-SYNC.md](docs/quibo/UPSTREAM-SYNC.md)         |
| Contributing                   | [CONTRIBUTING.md](.github/CONTRIBUTING.md)              |

## License and credits

Quibo is built on [Orca](https://github.com/stablyai/orca) by stablyai. It is released under the [MIT License](LICENSE), and the original notice, Copyright (c) 2026 Lovecast Inc., is kept there. Credits are in [NOTICE.md](NOTICE.md).
