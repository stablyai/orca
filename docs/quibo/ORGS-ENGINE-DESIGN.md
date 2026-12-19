# Quibo engine and organisations (Q-131)

**Status: design only. Nothing here is built.** No code starts until Omar has reviewed this page.

## The idea in one picture

```mermaid
flowchart LR
  subgraph laptop["Each person's computer"]
    app["Quibo app<br/>(client only)"]
    engine["Quibo engine<br/>(always-on service)"]
    local[("Local database")]
    agents["Claude / Codex agents<br/>(your own subscription)"]
    app -->|Tailscale| engine
    engine --> local
    engine --> agents
  end
  central[("Central database<br/>one per organisation")]
  subgraph cloud["Cloud, later"]
    runner["Cloud runner<br/>(company API keys)"]
    box["One container per agent"]
    runner --> box
  end
  engine <-->|sync and claims| central
  runner <-->|sync and claims| central
```

The app can also connect over Tailscale to an engine on another of your computers.

## Words used here

| Word               | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| Engine             | The service that runs the work: dispatcher, workflows, ticket CLI and MCP server |
| Dispatcher         | The part that picks ready tickets and starts agents                              |
| Organisation (org) | A team with its own data, people, secrets and budgets                            |
| Central database   | The shared Postgres of one org. It has the final word                            |
| Local database     | The copy on your computer. It works without network                              |
| Claim              | "This ticket is mine right now"                                                  |
| Lease              | A claim with an expiry time                                                      |
| Runner             | Anything that takes tickets and runs agents: a computer or a cloud container     |
| Tailscale          | A private network between your own machines                                      |

## Decisions already made

| #   | Decision                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Quibo has its own engine, started from the proven Learning Heroes factory engine (see [open question 1](#open-questions-for-omar)) |
| 2   | The engine is a separate service (launchd on the Mac now, a Docker image ready for later), not part of the app                     |
| 3   | Each org has its own central database, members, roles, secrets and budgets                                                         |
| 4   | Local first: everything works offline except claiming a ticket                                                                     |
| 5   | Personal subscriptions stay on their owner's computer and are never shared                                                         |
| 6   | A later cloud runner uses company API keys, one isolated container per agent                                                       |
| 7   | Learning Heroes is imported once; both systems run side by side until Omar switches                                                |
| 8   | Goals come later, as a layer inside an org                                                                                         |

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
- The MCP server follows the rules in [FACTORY-MCP.md](FACTORY-MCP.md): listens on `127.0.0.1` or Tailscale only, never the open internet.

## Data model

| Layer                            | Holds                                                                                                                                  | Never holds                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Central database (one per org)   | Members, roles, projects, tickets, events, messages, claims, runners, workflows, budgets, spend, shared secrets (encrypted), audit log | Personal Claude / Codex credentials               |
| Local database (one per machine) | A copy of the org data you may see, the outbox of unsent changes, the sync position                                                    | Other orgs mixed together: each org is kept apart |
| App                              | Which org is open, layout, window state                                                                                                | Tickets or secrets                                |
| Your computer                    | Your own subscriptions and keys                                                                                                        | Nothing of this is synced                         |

```mermaid
erDiagram
  MEMBER ||--o{ CLAIM : holds
  PROJECT ||--o{ TICKET : contains
  WORKFLOW ||--o{ TICKET : drives
  TICKET ||--o{ EVENT : records
  TICKET ||--o{ MESSAGE : has
  TICKET ||--o| CLAIM : has
  RUNNER ||--o{ CLAIM : runs
  MEMBER ||--o{ RUNNER : owns
  PROJECT ||--o{ BUDGET : limits
  GOAL ||--o{ MILESTONE : has
  MILESTONE ||--o{ TICKET : groups
```

| Record         | Main fields                                                 |
| -------------- | ----------------------------------------------------------- |
| Member         | id, name, role                                              |
| Ticket         | id, project, title, status, priority, version               |
| Event          | unique id, ticket, author, type, data, time, central number |
| Claim          | ticket, runner, lease id, claim number, expires at          |
| Runner         | id, owner, kind (local or cloud), last seen                 |
| Workflow       | name, steps, runner rule                                    |
| Budget         | scope, tiers, spent                                         |
| Goal (phase 6) | metric, target, budget, deadline                            |

Ticket ids are random unique ids, so two offline machines never create the same one. The short number people read is given by the central database.

**Org switcher:** today's hubs / Projects panel becomes "org, then project". A hub maps to one project inside an org.

## Sync

Every change is saved locally first and also written to an **outbox**. Sync sends the outbox and then downloads what others did.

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

The one thing that needs the network: only the central database can say "it's yours".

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

| Situation                            | What happens                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| You are offline                      | Read, write and comment locally. You cannot claim new tickets. The app says "Offline"                          |
| Offline while holding a claim        | Your agent keeps working. After the lease expires, someone else may claim the ticket                           |
| You reconnect after losing the claim | Your status change is refused. Your branch, notes and messages are kept and the ticket is flagged for a person |
| Two people claim at once             | The central database accepts exactly one                                                                       |
| Two edits to different fields        | Both are kept                                                                                                  |
| Two edits to the same field          | The first one to arrive stays. The other is saved in the history and shown to a person                         |
| Central database is down             | Same as offline, for everyone. Nobody can claim                                                                |
| The engine restarts                  | It reads its local database and checks which agent sessions are still alive. "Cannot tell" never means dead    |
| A budget is crossed while offline    | Spend is added when you reconnect. Totals can be late                                                          |
| The import runs twice                | No duplicates: each imported item keeps its original id                                                        |

## Security

| Role         | Read             | Create and comment | Claim and run             | Change workflows and budgets | Manage members and secrets |
| ------------ | ---------------- | ------------------ | ------------------------- | ---------------------------- | -------------------------- |
| Owner        | yes              | yes                | yes                       | yes                          | yes                        |
| Admin        | yes              | yes                | yes                       | yes                          | yes, except owners         |
| Member       | yes              | yes                | yes                       | no                           | no                         |
| Viewer       | yes              | no                 | no                        | no                           | no                         |
| Cloud runner | only its tickets | only its tickets   | where the workflow allows | no                           | no                         |

| Topic                | Rule                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Enforcement          | The central database checks the role for each person (one database login each, plus row-level security). Hiding a button is not security |
| Org separation       | One database per org, separate logins and keys                                                                                           |
| Shared org secrets   | Stored encrypted. The key is kept outside the database. Read only by the roles that need it                                              |
| Personal credentials | Stay on your computer. Never written to any database, event or log                                                                       |
| Network              | Tailscale only, plus a token. Nothing is open to the internet                                                                            |
| Cloud runner         | Company API keys only, limited by budgets and tiers (Q-084, Q-127). One container per agent, holding only what that ticket needs         |
| Approvals            | Only a person can approve. Agents cannot                                                                                                 |
| Leaving an org       | Access is removed centrally. Data already copied to that computer cannot be taken back, so shared secrets are rotated                    |

## Who may run a ticket

Each workflow has one **runner rule**. The default is the safest one.

| Rule                   | Who can claim      |
| ---------------------- | ------------------ |
| `local only` (default) | People's computers |
| `cloud only`           | Cloud runners      |
| `any`                  | Both               |

## Importing Learning Heroes

```mermaid
flowchart LR
  copy["Copy of the factory data<br/>(a backup file)"] --> importer["Importer<br/>run once"]
  importer --> org[("Learning Heroes org")]
  factory["Learning Heroes factory"] -.->|keeps running, untouched| factory
```

- Imports tickets, history and agent definitions. No secrets.
- Reads a backup copy, so the running factory is never queried or changed.
- Imported open tickets arrive **on hold**, so the two systems never work on the same ticket. Omar releases them when switching.
- After the import the two systems do not sync.

## Phases

```mermaid
flowchart LR
  p1["Phase 1<br/>Engine"] --> p2["Phase 2<br/>Orgs and import"] --> p3["Phase 3<br/>Sync and claims"] --> p4["Phase 4<br/>Teammates"] --> p5["Phase 5<br/>Cloud runner"] --> p6["Phase 6<br/>Goals"]
```

| Phase              | What                                                                                  | Done when                                                                |
| ------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1. Engine          | Dispatcher, workflows, ticket CLI, MCP server, launchd service, Docker image prepared | A test ticket goes from new to done with the app closed                  |
| 2. Orgs and import | Org database, org switcher, Learning Heroes import                                    | Two orgs switch cleanly; imported counts match the source                |
| 3. Sync and claims | Local and central databases, outbox, leases                                           | Two of Omar's machines work offline, reconnect, and never share a ticket |
| 4. Teammates       | Login, roles, database rules                                                          | A viewer is refused by the database itself when trying to write          |
| 5. Cloud runner    | Docker runner, company keys, runner rules                                             | An allowed ticket runs in a container and stops at its budget limit      |
| 6. Goals           | Goals, milestones, progress and cost panel                                            | A goal that falls behind shows up in Needs Omar                          |

Until phase 4, only Omar's own machines connect.

### Goals (phase 6)

```mermaid
flowchart TB
  goal["Goal: metric, budget, deadline"] --> m1["Milestone"] --> t1["Tickets"]
  goal --> panel["Progress and cost panel"]
  panel -->|off track| needs["Needs Omar"]
```

"Off track" means the metric is behind the time passed, or the money is being spent faster than the time.

## Open questions for Omar

| #   | Question                                                                                                                                                                         | Suggestion                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | "Copy the factory engine" conflicts with the current rule "do not copy code from the factory", and **this repository is public**: copying would publish company code. Which one? | Rewrite it here from the proven behaviour. Or move the engine to a private repository and copy there |
| 2   | May Learning Heroes tickets and history be stored in Quibo, including its central database? Who at the company decides?                                                          | Get a yes before phase 2                                                                             |
| 3   | Where does a central database live?                                                                                                                                              | On the Mac mini over Tailscale first; a hosted Postgres later                                        |
| 4   | Local database: Postgres or SQLite?                                                                                                                                              | Postgres first: one set of queries on both sides. Revisit before inviting teammates                  |
| 5   | Lease and heartbeat times?                                                                                                                                                       | 5 minutes and 30 seconds                                                                             |
| 6   | How do teammates log in?                                                                                                                                                         | Tailscale identity plus an invite, so no new account is needed                                       |
| 7   | Same field edited twice: is "first to arrive wins, a person checks" acceptable?                                                                                                  | Yes                                                                                                  |
| 8   | Budgets are soft tiers today (Q-127). Should the cloud runner, which pays per use, have a hard stop?                                                                             | Yes, a hard stop for cloud only                                                                      |
| 9   | May the import be run again just before switching, to bring over newer work?                                                                                                     | Yes, it is safe to repeat                                                                            |
