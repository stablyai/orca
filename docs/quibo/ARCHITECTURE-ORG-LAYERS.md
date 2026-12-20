# Architecture: org layers, git vs database, and stages

Status: approved by Omar on 20 Dec 2026. Builds on [ORGS-ENGINE-DESIGN.md](ORGS-ENGINE-DESIGN.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [UX-OPTION-B.md](UX-OPTION-B.md).

## The rule

If a change should be reviewed like code, it lives in **git**. If it changes all the time, belongs to one person, or is a secret, it lives in the **database** (Postgres, one per org).

| Git (reviewed, versioned, shared) | Database (live, personal, secret) |
|---|---|
| Org-config repo: `workflows/*.yaml`, role packs, skills, rules, knowledge | Live tickets, runs, logs |
| Product repos: code, repo rules, `env.example` (key names only) | Costs, approvals, audit |
| Specs | Members, roles, personal settings, caps |
| Retros | Hosts, environments, vault (encrypted secrets) |
| | Search index of the git content (a cache, can be rebuilt) |

LH AI is **not** fully migrated to a database. `knowledge/`, `.claude/skills`, `agents/`, `config/` and `openspec/` stay in git. `runtime/` and the live part of `tasks/` (state and logs) belong in the database.

## Stage 1 (now): the mini is host and server

There is no cloud database yet. Everything shared runs on the Mac mini.

```mermaid
flowchart LR
  subgraph LAPTOP["MacBook / teammate laptop"]
    APP["Quibo app<br/>Needs you, Factory, Ticket page,<br/>Library, Insights, Settings,<br/>Workspaces > Hosts"]
    KC["Keychain<br/>personal tokens"]
  end
  subgraph MINI["Mac mini (host + server)"]
    ENG["Quibo engine<br/>router, workflows, gates"]
    PG[("Postgres, one per org<br/>tickets, runs, costs, audit,<br/>members, envs, vault, index")]
    W["Workers<br/>specer, worker, tester, reviewer"]
    LH["LH AI factory"]
    AD["Adapters<br/>Watch / Sync / Native"]
    ENG --- PG
    ENG --> W
    LH --> AD --> ENG
  end
  subgraph GH["GitHub"]
    OC["org-config repo<br/>workflows, role packs,<br/>skills, rules, knowledge"]
    PR["product repos<br/>code, repo rules, env.example,<br/>specs, retros, PRs + CI"]
  end
  subgraph EXT["Outside services"]
    TT["Notion, Jira, Linear"]
    SV["Whop, HubSpot, DB"]
    EN["Demo, Staging, Prod (read-only)"]
  end
  APP -- "Tailscale + token" --> ENG
  KC -. "own tokens" .-> ENG
  OC -- "loaded + indexed" --> ENG
  PR -- "indexed" --> ENG
  TT --> ENG
  W --> EN
  W --> SV
  W -- "opens PR" --> PR
```

## Stage 2 (later): central cloud database

```mermaid
flowchart LR
  subgraph CLOUD["Cloud"]
    CPG[("Central Postgres, one per org")]
    CE["Cloud engine"]
    CE --- CPG
  end
  subgraph MINI["Mac mini (one host)"]
    M1["Engine + local-first copy"]
    MW["Workers"]
  end
  subgraph BOOK["MacBook (host or client)"]
    B1["App + local-first copy"]
  end
  subgraph MATE["Teammate"]
    T1["App + local-first copy"]
  end
  M1 <-->|sync| CPG
  B1 <-->|sync| CPG
  T1 <-->|sync| CPG
  M1 --> MW
  GH["GitHub: org-config + product repos"] --> CE
```

**Stage 1 must be built so that moving to stage 2 is just a database move**: all shared state goes through the engine API and Postgres (no mini-only files), connection settings point at a database URL, and git stays the source for config. These stages map onto the phases in ORGS-ENGINE-DESIGN.md: stage 1 = phases 1-2, stage 2 = phase 3 onward.

## Settings layers

```mermaid
flowchart TB
  O["Org layer (git, org-config repo)<br/>default workflows, role packs, gates, knowledge"] --> R["Repo layer (git, that repo)<br/>extra rules, test data notes"] --> P["Personal layer (DB + laptop keychain)<br/>view, tokens, caps, own skills, workflow variants"]
  P --> M["Merged config used by a run"]
```

Personal can **add** but never **remove** an org gate; the loader rejects a merge that drops one. Example: Rafael's personal workflow variant with 4 reviewers (UI/UX, code quality, security, tests).

## Role packs

Each role gets: prompt, skills, knowledge, model, tools, environment. The org provides defaults; a repo or a person can add to them.

| Role | Org default pack |
|---|---|
| Specer | spec skill, product knowledge, strong model |
| Worker | code skills, repo rules, fast model |
| Tester | testing knowledge, Demo environment |
| Reviewer | review checklist, any extra reviewers |

## Router

Ticket type and size pick a workflow. Workflows are configurable per org, with personal variants.

```mermaid
flowchart LR
  T["Ticket"] --> R{"Router<br/>type + size"}
  R -- "bug fix" --> B["worker > tester > 1 reviewer<br/>no specer, cheaper model"]
  R -- "feature" --> F["specer > human OK > worker > tester > reviewer"]
  R -- "personal variant" --> X["... > 4 reviewers<br/>UI/UX, code quality, security, tests"]
```

## Environments and connections

- Environments are per org: **Demo** (read+write), **Staging**, **Prod** (read-only; writing needs approval).
- Connections are per org or per user: Whop, HubSpot, DB, Notion, GitHub. A user's own token overrides the org's.
- Secrets live in the vault or the user's keychain, never in git. Repos only list key names (`env.example`).
- A worker gets only the keys of the environment its phase uses.
- Each run records the environment and connections it used (shown on the Timeline and in Insights/audit).

## Library and learning loop

Know-how and memory stay in git. Quibo indexes them (Library under More: Knowledge, Skills, Agents, Rules, Learnings; each org-wide or per repo). The ticket Timeline shows which skill or rule version a run used.

```mermaid
flowchart LR
  A["Retro"] --> B["Learning"] --> C["Proposed skill or rule PR"] --> D["Human approves"] --> E["Evals check it"]
```

## Existing factories: adapters

| Level | Quibo does | Org keeps |
|---|---|---|
| 1 Watch | Shows tickets, runs, costs, PRs | Its own factory and tools |
| 2 Sync | Also approve, comment, change status | Its factory does the work |
| 3 Native | Quibo's engine runs the agents | Only its ticket tool |

LH AI starts at **Watch**, built against the ET-99xx canary tickets only until the company approves LH data (phase 2). Quibo is never run against real LH data before then.

## Hosts

Workspaces > Hosts > Mac mini shows the agents per org, like the herdr tree today: Local and Mac mini > LEARNING HEROES > orchestrator, architect, listener, tickets, workers.

## Notes on existing docs

- ORGS-ENGINE-DESIGN.md lists workflows (name, steps, runner rule) as database rows. From now on, workflow **definitions** live in git (org-config repo); the database keeps a loaded copy plus personal variants.
- ORGS-ENGINE-DESIGN.md keeps repo secrets on "your computer". They now move to the vault or keychain, scoped per environment; `env.example` lists the names.
- UX-OPTION-B.md names Notion as source of truth. Here the ticket source is a per-org setting (Notion, Jira, GitHub, Linear or native).
