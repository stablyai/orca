# Quibo architecture in diagrams

Stage 1 (today): one host and one database per person. Dotted arrows and anything marked planned are not built yet (Q-324 to Q-329). Design details: [ARCHITECTURE-ORG-LAYERS.md](ARCHITECTURE-ORG-LAYERS.md).

## Contents

- [1. Overview](#1-overview)
- [2. Stage 1: several people and orgs](#2-stage-1-several-people-and-orgs)
- [3. Stage 2 (planned)](#3-stage-2-planned)
- [4. Org config repo (optional)](#4-org-config-repo-optional)
- [5. How the engine uses it](#5-how-the-engine-uses-it)
- [6. Org with no config repo](#6-org-with-no-config-repo)
- [7. Layers](#7-layers)
- [8. Environments and secrets (planned)](#8-environments-and-secrets-planned)
- [9. Library (planned)](#9-library-planned)
- [Case A: bug fix](#case-a-bug-fix)
- [Case B: feature](#case-b-feature)
- [Case C: Rafael's 4 reviewers](#case-c-rafaels-4-reviewers)
- [Case D: switching orgs](#case-d-switching-orgs)
- [Case E: new person joins](#case-e-new-person-joins)
- [Case F: a learning becomes a rule](#case-f-a-learning-becomes-a-rule)
- [Case G: Prod data](#case-g-prod-data)
- [Case H: LH AI watch adapter (planned)](#case-h-lh-ai-watch-adapter-planned)
- [Git or database?](#git-or-database)
- [Glossary](#glossary)

## 1. Overview

```mermaid
flowchart LR
  subgraph LAPTOP["💻 Your laptop"]
    APP["Quibo app<br/>org switcher:<br/>LH · Personal · + Add"]
  end
  subgraph HOST["🖥️ Your host (Mac mini)"]
    direction TB
    subgraph ENGINE["Engine"]
      direction TB
      LOAD["1. Settings loader<br/>repo → app → defaults"]
      ROUTER["2. Router<br/>bug → bugfix flow<br/>feature → feature flow"]
      WORK["3. Agents<br/>specer · worker ·<br/>tester · reviewers"]
      LOAD --> ROUTER --> WORK
    end
    subgraph DATA["Postgres (one per org)"]
      direction TB
      SET["App-edited org settings<br/>(only if no repo)"]
      ME["Your extras: caps,<br/>models, extra reviewers"]
      RUNS["Tickets · runs · logs ·<br/>costs · approvals"]
    end
    VAULT["🔐 Vault / Keychain<br/>tokens per environment"]
    DEF["Built-in defaults<br/>(ship with Quibo)"]
  end
  subgraph GH["🐙 GitHub"]
    direction TB
    CFG["Org config repo<br/>(optional)<br/>workflows · roles ·<br/>skills · rules · knowledge"]
    CODE["Product repos<br/>code + PRs + CI"]
  end
  subgraph OUT["🌐 Outside services"]
    direction TB
    TIX["Ticket tool<br/>Notion · Jira ·<br/>GitHub Issues"]
    ENVS["Environments<br/>Demo · Staging ·<br/>Prod (read-only)"]
    APPS["Connected apps<br/>Whop · HubSpot"]
  end
  APP -->|Tailscale| ENGINE
  CFG -. "git pull" .-> LOAD
  SET -.-> LOAD
  DEF -.-> LOAD
  ME --> LOAD
  TIX -->|new ticket| ROUTER
  VAULT -->|only that env's keys| WORK
  WORK -->|PR| CODE
  WORK --> ENVS
  WORK --> APPS
  WORK -->|results| RUNS
  WORK -->|status| TIX
  RUNS -. "retro → learning → PR" .-> CFG
```

Your laptop talks to your own host; the engine loads settings, routes tickets and runs agents.

## 2. Stage 1: several people and orgs

```mermaid
flowchart TB
  subgraph OMAR["Omar's machines"]
    OM["MacBook<br/>(Quibo app)"]
    subgraph OH["Mac mini host"]
      OE["Engine"]
      ODB[("Postgres<br/>LH data + Personal data<br/>kept separate per org")]
    end
    OM -->|Tailscale| OE
    OE --- ODB
  end
  subgraph RAF["Rafael's machines"]
    RM["Laptop<br/>(Quibo app)"]
    subgraph RH["Rafael's host"]
      RE["Engine"]
      RDB[("Postgres<br/>LH data only")]
    end
    RM --> RE
    RE --- RDB
  end
  subgraph OTHER["Another person (other org)"]
    XM["Laptop<br/>(Quibo app)"]
    subgraph XH["Their host"]
      XE["Engine"]
      XDB[("Postgres<br/>Org X data")]
    end
    XM --> XE
    XE --- XDB
  end
  subgraph GH["🐙 GitHub (shared code and rules)"]
    LHC["LH config + product repos"]
    PC["Omar's personal config"]
    XC["Org X config + repos"]
  end
  subgraph TIX["🌐 Ticket tools (shared work)"]
    NOT["Notion (LH)"]
    JIRA["Jira / GitHub Issues (Org X)"]
  end
  OE -->|LH| LHC
  OE -->|Personal| PC
  RE -->|LH| LHC
  XE --> XC
  OE <-->|LH tickets| NOT
  RE <-->|LH tickets| NOT
  XE <-->|tickets| JIRA
```

Each person has their own host and database; the team shares only through GitHub and ticket tools.

## 3. Stage 2 (planned)

```mermaid
flowchart LR
  subgraph H1["🖥️ Omar's host"]
    O[("Postgres<br/>local copy")]
  end
  subgraph H2["🖥️ Rafael's host"]
    R[("Postgres<br/>local copy")]
  end
  subgraph H3["🖥️ Org X host"]
    X[("Postgres<br/>local copy")]
  end
  subgraph CLOUD["🌐 Cloud (planned)"]
    C[("Central Postgres<br/>one per org")]
    V["Team views<br/>runs · costs · approvals"]
    C --> V
  end
  O -. "sync (planned)" .-> C
  R -. "sync (planned)" .-> C
  X -. "sync (planned)" .-> C
```

Later, each host syncs to a central cloud Postgres for team-wide views.

## 4. Org config repo (optional)

```text
quibo-org-config/
  org.yaml
  workflows/
    bugfix.yaml
    feature.yaml
  roles/
    specer.md
    worker.md
    tester.md
    reviewer-uiux.md
  skills/
  rules/
  knowledge/
```

```mermaid
flowchart TB
  subgraph GH["GitHub (org: Learning-Heroes)"]
    R["Repo: quibo-org-config<br/>(normal repo, PRs + reviews)"]
  end
  subgraph YOU["Your laptop"]
    E["You edit a workflow<br/>→ open PR"]
  end
  subgraph HOST["Your host (Mac mini)"]
    C["Local clone of<br/>quibo-org-config"]
    L["Quibo loader<br/>reads the files"]
    DB[("Postgres<br/>your personal settings,<br/>caps, tokens")]
    Q["Quibo uses the result:<br/>org rules + your extras"]
  end
  E -->|"PR merged"| R
  R -->|"git pull (on change)"| C
  C --> L
  DB --> L
  L --> Q
```

Edit, PR, merged, your host pulls, and the loader merges it with your personal settings.

## 5. How the engine uses it

```mermaid
sequenceDiagram
  participant GH as GitHub<br/>LH org-config repo
  participant E as Engine<br/>(your Mac mini)
  participant DB as Postgres<br/>(your Mac mini)
  participant W as Worker agent
  Note over E: 1. Setup, once
  E->>GH: git clone into ~/.quibo/orgs/learning-heroes/config
  E->>E: read org.yaml, workflows/, roles/, rules/
  Note over E: 2. Stay up to date
  loop every few minutes
    E->>GH: git fetch
    GH-->>E: new commit? (a PR was merged)
    E->>E: git pull and reload files
  end
  Note over E: 3. A ticket arrives
  E->>E: ticket is a bug, so pick workflows/bugfix.yaml
  E->>DB: load your personal extras (caps, tokens, extra reviewer)
  E->>E: merge them (org rules + your extras)
  E->>W: start worker with roles/worker.md + skills/
  W-->>E: PR opened
  E->>DB: save run, logs, cost
```

Clone once, fetch every few minutes, then per ticket: pick the workflow, add your extras, start agents, save results.

## 6. Org with no config repo

```mermaid
flowchart TB
  START["Engine loads org settings"] --> Q1{"Org has a<br/>config repo?"}
  Q1 -->|Yes| A["Read from the repo<br/>(reviewed, history, shared)"]
  Q1 -->|No| Q2{"Org edited settings<br/>in the Quibo app?"}
  Q2 -->|Yes| B["Read from Postgres<br/>(saved from the app)"]
  Q2 -->|No| C["Use Quibo's built-in defaults<br/>(bugfix + feature workflows,<br/>standard roles)"]
  A --> P["+ your personal extras"]
  B --> P
  C --> P
  P --> RUN["Run the ticket"]
```

Repo, then settings edited in the app, then built-in defaults; your personal extras go on top.

## 7. Layers

```mermaid
flowchart LR
  subgraph GH["🐙 GitHub"]
    ORG["1. Org layer<br/>org config repo"]
    REPO["2. Repo layer<br/>that product repo"]
  end
  subgraph HOST["🖥️ Your host"]
    ME["3. Personal layer<br/>Postgres + keychain"]
    RUN["Settings a run uses"]
  end
  ORG -->|"+ adds"| REPO -->|"+ adds"| ME --> RUN
  ME -. "can never remove<br/>an org gate" .-> ORG
```

Org, then repo, then personal. Personal can add, never remove an org gate.

## 8. Environments and secrets (planned)

```mermaid
flowchart LR
  subgraph GH["🐙 GitHub"]
    EX["env.example<br/>key names only"]
  end
  subgraph HOST["🖥️ Your host"]
    V["🔐 Vault / Keychain<br/>(planned)"]
    W["Worker<br/>phase: tester"]
  end
  subgraph OUT["🌐 Outside services"]
    D["Demo<br/>read + write"]
    S["Staging"]
    P["Prod<br/>read-only"]
    A["Whop · HubSpot"]
  end
  EX -.->|"which keys"| V
  V -->|"Demo keys only"| W
  W --> D
  W --> A
  W -. "needs approval" .-> P
```

A worker gets only its environment's keys; Prod is read-only and writing needs approval.

## 9. Library (planned)

```mermaid
flowchart LR
  subgraph GH["🐙 GitHub"]
    K["Skills · rules ·<br/>knowledge · retros"]
  end
  subgraph HOST["🖥️ Your host"]
    I[("Library index<br/>search cache (planned)")]
  end
  subgraph LAPTOP["💻 Your laptop"]
    L["More › Library<br/>(planned)"]
    T["Ticket Timeline<br/>which version ran"]
  end
  K -->|"indexed"| I
  I --> L
  I --> T
```

Know-how stays in git; Quibo indexes it and shows which version a run used.

## Case A: bug fix

```mermaid
flowchart LR
  T["🐞 Bug ticket<br/>(Notion)"] --> R{"Router<br/>(planned)"}
  R -->|"bugfix.yaml"| W["Worker<br/>cheap model"]
  W --> TE["Tester<br/>Demo env"]
  TE --> RV["1 reviewer"]
  RV --> PR["PR merged"]
```

No specer, cheap model, one reviewer.

## Case B: feature

```mermaid
sequenceDiagram
  participant R as Router
  participant S as Specer
  participant O as Omar<br/>(Needs you)
  participant W as Worker
  participant T as Tester
  participant V as Reviewer
  R->>S: feature.yaml
  S->>O: spec ready
  O->>W: approved
  W->>T: PR
  T->>V: tests pass
  V-->>O: ready to merge
```

Spec first, then Omar's OK, then code, tests and review.

## Case C: Rafael's 4 reviewers

```mermaid
flowchart LR
  W["Worker"] --> T["Tester"]
  T --> A["UI/UX reviewer<br/>(Rafael's extra)"]
  T --> B["Code quality<br/>(org reviewer)"]
  T --> C["Security<br/>(Rafael's extra)"]
  T --> D["Tests reviewer<br/>(Rafael's extra)"]
  A --> M["Merge"]
  B --> M
  C --> M
  D --> M
  A -. "PR to config repo<br/>to make it org-wide" .-> ORG["🐙 Org variant"]
```

Extra reviewers in Rafael's personal layer; a PR makes them org-wide.

## Case D: switching orgs

```mermaid
flowchart LR
  subgraph LAPTOP["💻 Omar's MacBook"]
    SW["Org switcher<br/>LH ⇄ Personal"]
  end
  subgraph HOST["🖥️ Mac mini"]
    subgraph LH["Learning Heroes"]
      L1[("LH Postgres")]
      L2["LH workers"]
    end
    subgraph PE["Personal"]
      P1[("Personal Postgres")]
      P2["Personal workers"]
    end
  end
  subgraph GH["🐙 GitHub"]
    LC["LH config repo"]
    PC["Personal config<br/>(or defaults)"]
  end
  SW --> LH
  SW --> PE
  LC --> LH
  PC -.-> PE
```

One host, two orgs, separate data and config.

## Case E: new person joins

```mermaid
sequenceDiagram
  participant N as New person
  participant H as Their own host
  participant GH as 🐙 GitHub
  participant T as Notion / Jira
  N->>H: install Quibo (engine + Postgres)
  N->>H: org switcher › Add org, paste repo URL
  H->>GH: git clone org config
  N->>H: connect ticket tool
  H->>T: read tickets
  N->>H: add own tokens (keychain)
  Note over N,H: never connects to anyone else's host
```

They install their own host; nobody connects to anyone else's.

## Case F: a learning becomes a rule

```mermaid
flowchart LR
  A["Retro<br/>ticket done"] --> B["Learning<br/>tests failed 3×"]
  B --> C["PR to config repo<br/>new rule"]
  C --> D{"Human<br/>approves?"}
  D -->|yes| E["Evals check it"]
  E --> F["Engine pulls<br/>new version"]
  D -. "no" .-> X["Closed"]
```

Retro, learning, PR, human approves, evals, engine pulls it.

## Case G: Prod data

```mermaid
sequenceDiagram
  participant W as Worker<br/>(inspector)
  participant E as Engine
  participant V as 🔐 Vault
  participant P as Prod DB
  participant O as Omar
  W->>E: need Prod data
  E->>V: Prod read-only keys
  V-->>W: read-only key
  W->>P: SELECT …
  W->>E: want to write
  E->>O: approve write?
  O-->>E: yes / no
  Note over W,O: run records env = Prod + connections used
```

Read-only keys; a write needs Omar's approval, and the run records it.

## Case H: LH AI watch adapter (planned)

```mermaid
flowchart LR
  subgraph HOST["🖥️ Omar's Mac mini"]
    LH["LH AI factory<br/>ticket.py · board · workers"]
    AD["Watch adapter<br/>(planned)<br/>ET-99xx only"]
    DB[("Postgres<br/>runs · PRs · costs")]
  end
  subgraph LAPTOP["💻 MacBook"]
    UI["Quibo app<br/>Pipeline · Insights"]
  end
  LH -->|reads| AD --> DB --> UI
  AD -. "later: Sync, Native" .-> LH
```

LH AI keeps running; the adapter copies only ET-99xx canary tickets into Quibo.

## Git or database?

| Git (reviewed, versioned)    | Database (live, personal, secret)        |
| ---------------------------- | ---------------------------------------- |
| Workflows (workflows/*.yaml) | Live tickets, runs, logs                 |
| Role packs, skills, rules    | Costs, approvals, audit                  |
| Knowledge, specs, retros     | Members, roles, personal settings, caps  |
| env.example (key names only) | Hosts, environments, vault               |
| Code                         | Library search index (rebuildable cache) |

## Glossary

| Word            | Meaning                                                            |
| --------------- | ------------------------------------------------------------------ |
| Host            | A machine running a Quibo engine, its Postgres and workers         |
| Engine          | Decides what runs, where and with which keys                       |
| Org             | A team with its own database, config and secrets                   |
| Org config repo | Optional GitHub repo: workflows, roles, skills, rules, knowledge   |
| Workflow        | The steps a ticket goes through, e.g. bugfix.yaml                  |
| Router          | Picks the workflow from ticket type and size                       |
| Role pack       | Prompt, skills, knowledge, model, tools and environment for a role |
| Gate            | A check before moving on: tests, evals, human OK                   |
| Environment     | Where an agent works: Demo, Staging, Prod                          |
| Vault           | Encrypted secrets on the host                                      |
| Adapter         | Connects an existing factory: Watch, Sync or Native                |
| Library         | Searchable index of the org's know-how in git                      |
| Stage 1 / 2     | Now: one DB per person. Later: plus a central cloud DB             |
