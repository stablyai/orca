# Quibo engine and organisations (Q-131)

**Status: Approved by Omar, 19 Dec 2026.** Nothing described here is built yet.

## The idea in one picture

**Phases 1-2: the Mac mini is the single host.** Engine, database and agents all live there. The MacBook app is a client.

```mermaid
flowchart LR
  book["MacBook<br/>Quibo app, direct only<br/>create, approve, launch, watch"]
  subgraph mini["Mac mini (the runner)"]
    engine["Quibo engine<br/>(always-on service)"]
    db[("Database")]
    agents["Claude / Codex agents<br/>(your own subscription)"]
    engine --> db
    engine --> agents
  end
  book -->|Tailscale| engine
```

**From phase 3: the central database is the source of truth.** Each machine has an engine and a local copy, and any machine with "run agents" on can run tickets.

```mermaid
flowchart LR
  book["MacBook<br/>run agents: off"]
  mini["Mac mini<br/>run agents: on"]
  cloud["Cloud runner, phase 5<br/>(company API keys,<br/>one container per agent)"]
  central[("Central database<br/>one per organisation")]
  book <-->|sync| central
  mini <-->|sync and claims| central
  cloud <-->|sync and claims| central
  book -->|Tailscale, to watch sessions| mini
```

## Run agents: the per-machine switch

Each computer has one switch, **run agents**.

| Switch | The machine                                                                     | Example  |
| ------ | ------------------------------------------------------------------------------- | -------- |
| On     | Is a runner: it claims tickets and runs their agents                            | Mac mini |
| Off    | Is **direct only**: create, approve, launch and watch. It never claims a ticket | MacBook  |

- **Launch** means "ask for this ticket to run now". The agent always runs on a runner, never on a direct-only machine. A launch from the MacBook runs on the Mac mini.
- **Watch** means opening that runner's session on your screen over Tailscale. A watched session accepts typing: what you type there goes to the runner.
- A launch still follows the workflow's [runner rule](#who-may-run-a-ticket). If no allowed runner is available, the ticket waits and says why.
- Turning the switch off stops new claims. Agents already running finish.
- In phases 1-2 only the mini has an engine, so only the mini can run.

## Words used here

| Word               | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| Engine             | The service that runs the work: dispatcher, workflows, ticket CLI and MCP server |
| Dispatcher         | The part that picks ready tickets and starts agents                              |
| Organisation (org) | A team with its own data, people, secrets and budgets                            |
| Central database   | The shared Postgres of one org. From phase 3 it has the final word               |
| Local database     | From phase 3, the copy on your computer. It works without network                |
| Claim              | "This ticket is mine right now"                                                  |
| Lease              | A claim with an expiry time                                                      |
| Runner             | Anything that runs agents: a computer with "run agents" on, or a cloud container |
| Tailscale          | A private network between your own machines                                      |
| Needs Omar         | The list of things that wait for a person                                        |

## Decisions already made

| #   | Decision                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Quibo has its own engine, rewritten from scratch in this repository. No code is copied from the Learning Heroes factory, because this repository is public                      |
| 2   | The engine is a separate service (launchd on the Mac mini now, a Docker image ready for later), not part of the app                                                             |
| 3   | Each org has its own central database, members, roles, secrets and budgets                                                                                                      |
| 4   | From phase 3, local first: you can read and write offline, but not claim a ticket                                                                                               |
| 5   | Personal subscriptions stay on their owner's computer and are never shared                                                                                                      |
| 6   | A later cloud runner uses company API keys, one isolated container per agent                                                                                                    |
| 7   | Learning Heroes is imported once; both systems run side by side until Omar switches. The import is blocked until the company approves it ([pending](#pending-company-approval)) |
| 8   | Goals come later, as a layer inside an org                                                                                                                                      |
| 9   | Each machine has a "run agents" switch. The MacBook is direct only, the Mac mini is the runner                                                                                  |
| 10  | In phases 1-2 the Mac mini is the single host (engine, database, agents) and the MacBook app is a client                                                                        |

## The engine

```mermaid
flowchart TB
  app["Quibo app"] --> api["Engine API<br/>token required"]
  tools["Agents"] --> mcp["MCP server"]
  you["You, in a terminal"] --> cli["Ticket CLI"]
  api --> core["Workflows and rules"]
  mcp --> core
  cli --> core
  core --> db[("Local database")]
  disp["Dispatcher"] --> core
  disp --> agents["Agent sessions"]
  sync["Sync"] --> db
  sync --> central[("Central databases")]
```

- One door for changes: app, CLI and MCP all go through the same rules.
- Quitting the app does not stop the engine or the agents.
- A machine with "run agents" off never starts its dispatcher. In phases 1-2 the MacBook has no engine, database or sync: its app calls the mini's Engine API.
- The MCP server follows the rules in [FACTORY-MCP.md](FACTORY-MCP.md): listens on `127.0.0.1` or Tailscale only, never the open internet.

## Data model

| Layer                                          | Holds                                                                                                                                                                                    | Never holds                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Central database (one per org)                 | Members, roles, projects, tickets, events, messages, claims, machines, workflows, budgets, spend, session usage, ticket facts, ticket evaluations, shared secrets (encrypted), audit log | Personal Claude / Codex credentials               |
| Local database (one per machine, from phase 3) | A copy of the org data you may see, the outbox of unsent changes, the sync position                                                                                                      | Other orgs mixed together: each org is kept apart |
| App                                            | Which org is open, layout, window state                                                                                                                                                  | Tickets or secrets                                |
| Your computer                                  | Your own subscriptions, keys and repo secrets                                                                                                                                            | Nothing of this is synced                         |

In phases 1-2 both database rows are one database on the Mac mini.

```mermaid
erDiagram
  MEMBER ||--o{ CLAIM : holds
  PROJECT ||--o{ TICKET : contains
  WORKFLOW ||--o{ TICKET : drives
  TICKET ||--o{ EVENT : records
  TICKET ||--o{ MESSAGE : has
  TICKET ||--o| CLAIM : has
  MACHINE ||--o{ CLAIM : runs
  MEMBER ||--o{ MACHINE : owns
  PROJECT ||--o{ BUDGET : limits
  GOAL ||--o{ MILESTONE : has
  MILESTONE ||--o{ TICKET : groups
```

| Record             | Main fields                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Member             | id, name, role                                                                                                   |
| Ticket             | id, project, title, status, priority, version                                                                    |
| Event              | unique id, ticket, author, type, data, time, central number                                                      |
| Claim              | ticket, machine, lease id, claim number, expires at                                                              |
| Machine            | id, owner, name, kind (computer or cloud), run agents on/off, last seen, Quibo version, access token             |
| Workflow           | name, steps, runner rule, required secret names                                                                  |
| Budget             | scope, tiers, spent                                                                                              |
| Spend              | ticket, machine, amount, time                                                                                    |
| Session usage      | ticket, claim, step, machine, runner, agent session, model, tokens, cost in USD, times                           |
| Ticket facts       | ticket, source link, branch, pull request, CI result, review rounds, merged at, reverted by                      |
| Ticket evaluations | ticket, machine, pull request, merge commit, model, cost in USD, verdict per requirement, summary, partial, time |
| Goal (phase 6)     | metric, target, budget, deadline                                                                                 |

Ticket ids are random unique ids, so two offline machines never create the same one. The short number people read is given by the central database.

**Org switcher:** today's hubs / Projects panel becomes "org, then project". A hub maps to one project inside an org.

## Sync

Starts in phase 3. Every change is saved locally first and also written to an **outbox**. Sync sends the outbox and then downloads what others did.

```mermaid
sequenceDiagram
  participant E as Your engine
  participant L as Local database
  participant C as Central database
  E->>L: save change and add it to the outbox
  Note over E,L: works with no network
  E->>C: send outbox (each change has a unique id)
  C-->>E: accepted, or conflict
  E->>C: give me everything after number 120
  C-->>E: events 121 to 140
  E->>L: apply them and remember 140
```

| Rule                                                            | Why                        |
| --------------------------------------------------------------- | -------------------------- |
| Sending the same change twice has no effect                     | Retries are safe           |
| Events and messages are only added, never edited                | They cannot conflict       |
| The central database numbers events in the order they are saved | A machine never skips one  |
| Time decisions use the central clock                            | Laptop clocks can be wrong |

This reuses the offline queue (Q-102), the session sync (Q-100) and the multi-owner types (Q-101, [MULTI-OWNER.md](MULTI-OWNER.md)). Those are building blocks, not the finished sync.

## Claiming a ticket

Only the database with the final word can say "it's yours": the mini's database in phases 1-2, the central database from phase 3. Claims and leases work the same way in both, and only machines with "run agents" on ask.

```mermaid
sequenceDiagram
  participant A as Ana's engine
  participant C as Central database
  participant B as Ben's engine
  A->>C: claim ticket 42
  B->>C: claim ticket 42
  C-->>A: yes, claim number 7, expires in 5 min
  C-->>B: no, Ana has it
  loop every 30 seconds
    A->>C: still here, extend claim 7
  end
  A->>C: ticket done (claim 7)
  C-->>A: saved, claim released
```

```mermaid
stateDiagram-v2
  [*] --> Free
  Free --> Claimed: central database says yes
  Claimed --> Claimed: heartbeat
  Claimed --> Free: finished or released
  Claimed --> Free: lease expired
```

The **claim number** goes up with every new claim. The central database refuses a ticket change that carries an old number, so a machine that comes back late cannot overwrite the new owner's work.

## When things go wrong

| Situation                                             | What happens                                                                                                                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phases 1-2: the MacBook cannot reach the mini         | The app says "Offline". You see what was already loaded but cannot change or launch anything. Agents on the mini keep working                                   |
| From phase 3: you are offline                         | Read, write and comment locally. A launch waits in the outbox. You cannot claim new tickets                                                                     |
| Offline while holding a claim                         | Your agent keeps working but does not push. After the lease expires, someone else may claim the ticket                                                          |
| You reconnect after losing the claim                  | Your status change and push are refused. Your branch, notes and messages are kept and the ticket is flagged for a person                                        |
| Two people claim at once                              | The database accepts exactly one                                                                                                                                |
| Two edits to different fields                         | Both are kept                                                                                                                                                   |
| Two edits to the same field                           | The first one to arrive stays. The other is saved in the history and shown to a person                                                                          |
| Central database is down                              | Same as offline, for everyone. Nobody can claim                                                                                                                 |
| Database is away longer than the lease, run open      | If nobody claimed or released the ticket meanwhile, the run takes its lease back and records the result. Recovery leaves it alone                               |
| The engine restarts                                   | It reads its database and checks which agent sessions are still alive. "Cannot tell" never means dead                                                           |
| Runner reboots or updates macOS mid-agent             | The lease expires. The worktree and branch are kept and the ticket is queued again. The same machine reuses the worktree; another one only gets what was pushed |
| Runner is low on RAM or disk                          | It stops claiming until there is room again. Running agents continue                                                                                            |
| Subscription 5-hour limit reached                     | The runner stops claiming until the limit resets, or switches to another account of the same owner if one is set up                                             |
| Workflow pinned to an offline machine                 | Tickets wait. After 30 minutes they appear in Needs Omar, where a person may allow another machine once                                                         |
| App and engine run different Quibo versions           | They check versions when connecting. An incompatible database schema is refused with an "update Quibo" message. The engine does the same with a database        |
| A repo secret exists on one machine only              | A runner checks the workflow's required secrets before claiming. If no runner has them, the ticket goes to Needs Omar                                           |
| An agent or machine that lost the claim tries to push | Only the claim holder pushes to the ticket branch. The engine checks the claim before every push                                                                |
| An agent waits for a person's approval                | It makes no model calls, so it burns no tokens. The engine, not the agent, keeps the lease alive with its normal heartbeat                                      |
| A ticket is cancelled or deleted                      | Its agent is stopped first. Until the runner confirms, the ticket shows "Stopping". It is never queued again                                                    |
| A ticket is done                                      | Its worktree is removed to free disk. It is kept, and flagged, if it has uncommitted or unpushed work. Plain folder workspaces are never deleted                |
| A ticket ran on more than one machine                 | Every run records its cost against the ticket, so the total follows the ticket                                                                                  |
| A device is lost or stolen                            | An owner or admin revokes its token centrally (on the mini in phases 1-2). See [Security](#security)                                                            |
| A budget is crossed while offline                     | Spend is added when you reconnect. Totals can be late                                                                                                           |
| The import runs twice                                 | No duplicates: each imported item keeps its original id                                                                                                         |

## Security

| Role         | Read             | Create and comment | Claim and run             | Change workflows and budgets | Manage members and secrets |
| ------------ | ---------------- | ------------------ | ------------------------- | ---------------------------- | -------------------------- |
| Owner        | yes              | yes                | yes                       | yes                          | yes                        |
| Admin        | yes              | yes                | yes                       | yes                          | yes, except owners         |
| Member       | yes              | yes                | yes                       | no                           | no                         |
| Viewer       | yes              | no                 | no                        | no                           | no                         |
| Cloud runner | only its tickets | only its tickets   | where the workflow allows | no                           | no                         |

| Topic                 | Rule                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Enforcement           | The central database checks the role for each person (one database login each, plus row-level security). Hiding a button is not security |
| Org separation        | One database per org, separate logins and keys                                                                                           |
| Shared org secrets    | Stored encrypted. The key is kept outside the database. Read only by the roles that need it                                              |
| Personal credentials  | Stay on your computer. Never written to any database, event or log                                                                       |
| Network               | Tailscale only, plus one token per machine. Nothing is open to the internet                                                              |
| Lost or stolen device | Revoke its token and database login centrally, remove it from Tailscale and rotate the secrets it held                                   |
| Launch and watch      | A direct-only machine launches onto its owner's runners or a cloud runner. Watching a session works only between your own machines       |
| Cloud runner          | Company API keys only, limited by budgets and tiers (Q-084, Q-127). One container per agent, holding only what that ticket needs         |
| Approvals             | Only a person can approve. Agents cannot                                                                                                 |
| Leaving an org        | Access is removed centrally. Data already copied to that computer cannot be taken back, so shared secrets are rotated                    |

An invite (`quibo-engine member invite`) is a single-use, expiring code for one member's database login, stored hashed. Gap: the Tailscale identity is not checked, so whoever holds the code and can reach the database may redeem it.

## Who may run a ticket

Each workflow has one **runner rule**. The default is the safest one.

| Rule                                   | Who can claim                                  |
| -------------------------------------- | ---------------------------------------------- |
| `local only` (default)                 | People's computers with "run agents" on        |
| `cloud only`                           | Cloud runners                                  |
| `any`                                  | Both                                           |
| A specific machine, e.g. only Mac mini | That machine and no other, if its switch is on |

"Local" means a person's computer, not the one you are sitting at. A rule never turns a switch on.

## Phase 1 screens

The MacBook shows what is happening on the mini. These use the existing design system ([STYLEGUIDE.md](../STYLEGUIDE.md)).

| Screen part       | What you see                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Cards and workers | A machine label on every one: `mini`, `MacBook` or `cloud`. A card nobody has claimed shows its pinned machine, or "Not assigned" |
| Machines list     | Each machine with its name, status (online, offline, not claiming and why), "run agents" switch and agent count                   |
| Remote session    | Opens as a normal tab, with a "Running on Mac mini" banner                                                                        |
| Status bar        | Connection to the mini, and how many changes are waiting to sync                                                                  |

The labels cover all three kinds from the start, although in phase 1 only `mini` runs agents. The waiting-to-sync count stays at 0 until phase 3, because before that the MacBook keeps no database.

## Importing Learning Heroes

**Blocked:** this import (phase 2) does not start until the company approves it. See [pending company approval](#pending-company-approval).

```mermaid
flowchart LR
  copy["Copy of the factory data<br/>(a backup file)"] --> importer["Importer<br/>safe to repeat"]
  importer --> org[("Learning Heroes org")]
  factory["Learning Heroes factory"] -.->|keeps running, untouched| factory
```

- Imports tickets, history and agent definitions. No secrets.
- Reads a backup copy, so the running factory is never queried or changed.
- Imported open tickets arrive **on hold**, so the two systems never work on the same ticket. Omar releases them when switching.
- It may be run again just before switching, to bring over newer work.
- After the import the two systems do not sync.

## Phases

```mermaid
flowchart LR
  p1["Phase 1<br/>Engine"] --> p2["Phase 2<br/>Orgs and import"] --> p3["Phase 3<br/>Sync and claims"] --> p4["Phase 4<br/>Teammates"] --> p5["Phase 5<br/>Cloud runner"] --> p6["Phase 6<br/>Goals"]
```

| Phase              | What                                                                                                                                                                                                     | Done when                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1. Engine          | On the mini: dispatcher, workflows, claims and leases, ticket CLI, MCP server, launchd service, Docker image prepared. On the MacBook: client over Tailscale and the [phase 1 screens](#phase-1-screens) | A ticket launched from the MacBook runs on the mini, can be watched in a tab, and finishes with the MacBook app closed |
| 2. Orgs and import | Org database on the mini, org switcher, Learning Heroes import (blocked until company approval)                                                                                                          | Two orgs switch cleanly; once the import is approved, imported counts match the source                                 |
| 3. Sync and claims | Central and local databases, outbox, claims moved to the central database, any machine with "run agents" on                                                                                              | With the switch on for both, two of Omar's machines work offline, reconnect, and never share a ticket                  |
| 4. Teammates       | Login, roles, database rules                                                                                                                                                                             | A viewer is refused by the database itself when trying to write                                                        |
| 5. Cloud runner    | Docker runner, company keys, runner rules                                                                                                                                                                | An allowed ticket runs in a container and stops at its budget limit                                                    |
| 6. Goals           | Goals, milestones, progress and cost panel                                                                                                                                                               | A goal that falls behind shows up in Needs Omar                                                                        |

Until phase 4, only Omar's own machines connect.

### Goals (phase 6)

```mermaid
flowchart TB
  goal["Goal: metric, budget, deadline"] --> m1["Milestone"] --> t1["Tickets"]
  goal --> panel["Progress and cost panel"]
  panel -->|off track| needs["Needs Omar"]
```

"Off track" means the metric is behind the time passed, or the money is being spent faster than the time.

## Decided questions

Omar approved these on 19 Dec 2026.

| Question                                                                      | Decision                                                                                                                         |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Copy the factory engine, or rewrite it?                                       | Rewrite it in Quibo from scratch. No factory code is copied                                                                      |
| From phase 3, where does the central database live?                           | On the Mac mini over Tailscale first, then a hosted Postgres. While it is on the mini, no machine can claim when the mini is off |
| Database: Postgres or SQLite?                                                 | Postgres first: one set of queries on the host and on each machine. Revisit before inviting teammates                            |
| Lease and heartbeat times?                                                    | 5 minutes and 30 seconds                                                                                                         |
| How do teammates log in?                                                      | Tailscale identity plus an invite, so no new account is needed                                                                   |
| Same field edited twice?                                                      | The first to arrive wins, and a person checks                                                                                    |
| Should the cloud runner, which pays per use, have a hard stop?                | Yes, a hard stop for cloud only. Other budgets stay soft tiers (Q-127)                                                           |
| May the import be run again just before switching?                            | Yes, it is safe to repeat (once the import is approved)                                                                          |
| How long before a ticket pinned to an offline machine goes to Needs Omar?     | 30 minutes                                                                                                                       |
| In phases 1-2, should the MacBook save changes while the mini is unreachable? | No. There is no offline queue on the MacBook; offline work arrives in phase 3                                                    |
| Does a watched remote session accept typing?                                  | Yes. What you type goes to the runner                                                                                            |

## Pending company approval

Not decided yet.

| Question                                                                                                                | State                                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| May Learning Heroes tickets and history be stored in Quibo, including its central database? Who at the company decides? | Waiting for company approval. The phase 2 import is blocked until then |
