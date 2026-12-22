# Quibo architecture

> Orca wrap plan (Quibo as the outer layer around Orca): see [orca-wrap/](./orca-wrap/README.md).

Quibo is a fork of [Orca](https://github.com/stablyai/orca) (Electron, MIT) that puts a software
factory's tickets, messages and agent workers inside the app. The factory itself is not in this repo:
Quibo reads it, shows it, and asks it to do things.

Words used here:

| Word   | Meaning                                                                  |
| ------ | ------------------------------------------------------------------------ |
| Engine | The factory's own checkout: ticket CLI, MCP server, panel scripts        |
| Hub    | One project's folder; `workspace.json` points to its engine and database |
| Worker | A coding agent running in a terminal pane, named `<role>[-<ticket>]`     |
| Host   | Whatever owns those panes: the app itself, or [Herdr](#herdr-adapter)    |

## The four parts

```mermaid
flowchart LR
  subgraph face["Orca face (this app)"]
    direction TB
    ui["Window: sidebar, status bar,<br/>command palette, diff comments"]
    core["Main process, plugin host,<br/>terminal daemon"]
    ui <--> core
  end
  subgraph bridge["Quibo bridge (@quibo/core + plugin)"]
    direction TB
    plugin["Bundled plugin<br/>panels and worker"]
    lib["src/packages/quibo<br/>readers, adapters, panel runner"]
    plugin --> lib
  end
  subgraph brain["Factory brain (external)"]
    direction TB
    db[("Postgres<br/>tickets, messages")]
    mcp["Engine MCP server"]
    scripts["Panel scripts<br/>ticket CLI"]
  end
  subgraph hosts["Worker hosts"]
    direction TB
    panes["App terminal panes"]
    herdr["Herdr panes"]
  end

  core <-->|"plugin RPC"| plugin
  lib -->|"read only, LISTEN"| db
  lib -->|"send, reply, ack"| mcp
  lib -->|"run without a shell"| scripts
  lib -->|"app CLI"| panes
  lib -->|"herdr CLI"| herdr
  mcp --> db
```

Arrows show who calls whom. Quibo never writes to the database: every change to a message goes
through the engine's MCP server.

## Package boundaries

| Boundary       | Where                                          | Owns                                         | May depend on                                                     |
| -------------- | ---------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------- |
| Orca core      | `src/main`, `src/renderer`, daemon             | Window, terminals, worktrees, plugins        | Nothing in Quibo, except as listed [below](#touches-in-orca-core) |
| Factory plugin | `resources/plugins/launch/quibo.quibo-factory` | Panels, settings, alerts, commands           | Plugin API and its bundled copy of core                           |
| `@quibo/core`  | `src/packages/quibo`                           | Factory reading, host adapters, panel runner | Its own npm packages, `@orca/process-host`                        |
| Factory        | Outside this repo                              | Tickets, messages, rules, scripts            | Not Quibo                                                         |
| Hosts          | App CLI, `herdr` CLI                           | Agent panes                                  | Not Quibo                                                         |

## Orca face

The plugin has two halves. `src/*.tsx` declares the panels, which the app draws with its own
components. `worker/*.mjs` runs in the plugin host and does the work. A panel only asks the worker
for data or an action.

```mermaid
flowchart LR
  subgraph app["Orca app"]
    direction TB
    side["Sidebar panels:<br/>Kanban, Inbox, Workers, Health,<br/>Projects, Agents, Panels"]
    bar["Status bar:<br/>Inbox, Health"]
    diff["Diff comment:<br/>send to factory"]
  end
  subgraph host["Plugin host"]
    direction TB
    main["worker/main.mjs<br/>registers handlers"]
    feat["Features: inbox, needs-you queue,<br/>ticket detail, workers, context meter,<br/>stale sessions, worktree, alerts"]
    main --> feat
  end
  subgraph bundles["Generated bundles"]
    direction TB
    qc["quibo-core.mjs<br/>database, MCP, hub, panels"]
    qh["quibo-herdr.mjs<br/>app and Herdr adapters"]
  end

  side <-->|"request / data"| main
  bar <--> main
  diff -->|"send-diff-comment"| main
  feat --> qc
  feat --> qh
```

The plugin cannot load the app's `node_modules`, so `@quibo/core` is bundled into those two files
with `pnpm generate:quibo-factory-core` (`--check` fails when they are stale). The app trusts the
bundled plugin through a content hash in `resources/plugins/launch/bundled-plugins.json`.

The **Sample data** setting (or `QUIBO_FIXTURE_MODE=1`) swaps the database and hosts for built-in
fixtures.

## Quibo bridge

```mermaid
flowchart LR
  subgraph core["src/packages/quibo/src"]
    direction TB
    hub["hub/<br/>find hubs, read workspace.json"]
    br["bridge/<br/>database reader and feed, MCP client,<br/>reconnect, ticket CLI, host contract"]
    pan["panels/<br/>contract, runner, scheduler"]
    ad["adapters/<br/>app, Herdr, both together"]
    wk["workers/<br/>list, actions, idle, stale, context"]
    defs["agent-definitions/<br/>read and review agent files"]
    wk --> ad --> br
  end
  subgraph factory["Factory side"]
    direction TB
    files["Hub folder<br/>workspace.json + local overrides"]
    db[("Postgres")]
    mcp["Engine MCP server"]
    sc["hub/panels, engine/panels"]
  end

  hub --> files
  defs --> files
  br --> db
  br --> mcp
  pan --> sc
```

- **Projects.** A hub is found from `$FACTORY_HUB`, the nearest `workspace.json` above the current
  folder, or `~/.config/factory/hub`. `workspace.local.json` overrides it. Secrets are stored as
  references, not values.
- **Reading.** Tickets and messages come straight from Postgres with a read-only reader. The
  connection string comes from the project, then the plugin's env file, then (macOS only) the
  Keychain.
- **Live updates.** Quibo listens for Postgres notifications and also reloads on a short timer.
- **Writing.** Send, reply and mark-read go through the engine's MCP server.
- **Custom panels.** Any script that answers the [panel contract](PANEL-CONTRACT.md) shows up in the
  app.

```mermaid
sequenceDiagram
  participant P as Panel
  participant W as Plugin worker
  participant D as Postgres
  participant M as Engine MCP server
  D-->>W: NOTIFY (new ticket or message)
  W-->>P: data changed
  P->>W: reload
  W->>D: read
  D-->>W: rows
  W-->>P: tickets or messages
  P->>W: reply
  W->>M: reply tool
  M->>D: write
```

## Factory brain

Everything that decides what work happens lives in the engine. Quibo relies on only four surfaces:

| Surface       | Used for                             |
| ------------- | ------------------------------------ |
| Postgres      | Reading tickets, events and messages |
| MCP server    | Messaging                            |
| Panel scripts | Project-specific views and actions   |
| `ticket.py`   | Read-only `list`, `show`, `status`   |

### Quibo's own MCP server

`src/packages/quibo/src/factory-mcp` is a separate program that lets another agent ask about a
factory. The app does not start it. It offers read tools only (projects, tickets, inbox, needs-owner,
workers, usage), requires a token, and listens on `127.0.0.1:7733` unless Tailscale is chosen.
Write tools are not built; see [FACTORY-MCP.md](FACTORY-MCP.md) for the plan.

```mermaid
flowchart LR
  agent["Outside agent"] -->|"HTTP + token"| srv["factory-mcp<br/>read tools"]
  srv --> cli["Engine ticket CLI"]
  srv --> db[("Postgres")]
  srv --> host["Herdr or app adapter"]
  srv -->|"audit"| log["stderr"]
```

## Herdr adapter

Both hosts implement one contract (`bridge/host-contract.ts`). The plugin joins them: it lists panes
from both, but starts new workers only in the app. Herdr is kept for panes that already run there.

```mermaid
flowchart LR
  ui["Workers panel<br/>pause, resume, stop, compact,<br/>close idle or stale"] --> t["Transition adapter"]
  t -->|"pane id starts term_<br/>and all new workers"| o["App adapter"]
  t -->|"other panes"| h["Herdr adapter"]
  o -->|"orca / orca-ide / orca.cmd"| d["Orca terminal daemon"]
  h -->|"herdr CLI, optional session"| hs["Herdr server"]
  d --> a1["Agent CLI"]
  hs --> a2["Agent CLI"]
```

- A host that is missing or not running just lists no panes.
- If two panes share a name, an action is refused and not guessed.
- App panes live in Orca's [terminal daemon](DAEMON.md), so they survive quitting the window.
- The app adapter keeps worker names in a registry file in the app's user data folder.

## Touches in Orca core

The goal is to keep Quibo in its own folders so upstream merges stay easy ([GIT.md](GIT.md)). Places
where core does know about Quibo include:

| Place                                                       | What                                   |
| ----------------------------------------------------------- | -------------------------------------- |
| `src/main/plugins/bootstrap/plugin-bundled-approval.ts`     | Lists the bundled plugin as approved   |
| `src/renderer/src/components/cmd-j/`                        | "Quibo Factory Layout" palette action  |
| `src/renderer/src/components/diff-comments/`                | Factory as a diff comment target       |
| `src/renderer/src/components/right-sidebar/plugin-panels/`  | Dev fixtures that import plugin panels |
| `src/main/ssh/`, `src/main/ipc/ssh/`                        | Timed retry of dropped saved forwards  |
| `config/`, `package.json`, `.github/workflows/quibo-ci.yml` | Bundling, type checks, branding, CI    |

This table is not the full diff against upstream; branding and product changes are elsewhere.
See [the wrapper boundary](orca-wrap/ARCHITECTURE.md#9-the-wrapper-boundary-on-main) for the measured state.
`config/scripts/quibo-core-guard.mjs` lists every file changed outside Quibo's folders.

## In the package but not wired into the app

`@quibo/core` also exports Slack (`integrations/slack`) and GitHub pull request status
(`integrations/github`) code. A search of the app and plugin found no caller for either.
