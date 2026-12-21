# Orca wrap: final architecture

Rule: **Quibo decides, Orca executes.** No file in Orca's core is modified.

## 1. Where things live (per-org Orca profiles)

Each organization gets its own isolated Orca profile (`lh-prod`, `qb-personal`) served by `orcad` (`src/main/orca-profiles/profile-storage-paths.ts`, `src/main/orcad/orcad-served-profile.ts`). Bots (`SOUL.md` + `MEMORY.md`), automations, Claude accounts, memory and Slack connectors stay strictly scoped per org.

```mermaid
flowchart LR
  subgraph Mini["Mac mini (24/7, 16 GB, max 5 workers)"]
    subgraph Quibo["Outer layer: Quibo (our code)"]
      QE["quibo-engine :7741 QB / :7742 LH<br/>orgs, least-privilege RBAC, flows, leases, signed gates, budgets, Notion sync"]
      PG[("PostgreSQL 17<br/>quibo + quibo_lh")]
      AD["Thin adapter (RPC / CLI)<br/>org -> profile routing & RBAC guard"]
      QE --> PG
      QE --> AD
    end
    subgraph Orca["Inner core: Orca (unmodified, per-org profiles)"]
      P_LH["Profile: lh-prod (orcad WS)<br/>LH Lead Bot (SOUL.md/MEMORY.md), LH automations, LH Claude account"]
      P_QB["Profile: qb-personal (orcad WS)<br/>Quibo Bots, QB automations, Omar personal Claude account"]
      CORE["daemon + worktrees + local cron + rate-limits auto-switch + agent-hooks + browser + ai-vault"]
      P_LH --> CORE
      P_QB --> CORE
    end
    AD --> P_LH
    AD --> P_QB
  end
  subgraph MacBook["Omar's MacBook"]
    APP["Quibo.app<br/>Orca + Quibo plugin UI"]
    LORCAD["orcad local (optional, max 2 workers)"]
  end
  subgraph Cloud["Cloud"]
    NO["Notion (LH source of truth)"]
    GH["GitHub (PRs, CI, webhooks)"]
    SL["Slack #lh-factory-alerts"]
  end
  APP --> QE
  APP --> P_LH
  QE --> NO
  QE --> SL
  QE --> GH
```

## 2. Wrapping Orca Bots (LH Lead Agent = an Orca Bot)

Orca Bots already exist in our fork (`src/main/bots/`, 782 files): each bot has a home folder with `SOUL.md` and `MEMORY.md`, long-running threads, self-scheduling, worktree worker sessions that open PRs, and subscription auto-switch (`src/main/rate-limits/`, `src/main/claude-accounts/`).

- **LH Lead Agent** runs as an Orca Bot inside profile `lh-prod`. It is the only LH agent Omar talks to directly.
- **No full-access default:** Orca Bots default to broad host/tool access, and anyone allowed to message a bot from Slack inherits it. Quibo's outer layer replaces that with **least-privilege RBAC** in `quibo-engine`: external/unprivileged callers default to read-only, mutating worktree actions require org-member permission, and human gates (`spec`, `merge`, `deploy`) require Omar's signed approval in Postgres.
- **Awake-machine catch:** bots only run while their host is awake, so `lh-prod` runs on the 24/7 Mac mini under `launchd`.

## 3. An LH ticket from Notion to merge

```mermaid
sequenceDiagram
  participant N as Notion
  participant E as quibo-engine
  participant A as Adapter (RBAC + profile)
  participant O as orcad (lh-prod) + Bot
  participant G as GitHub
  participant Y as Needs you + Slack
  participant M as Omar
  N->>E: 1. New ticket ET-xxxx (watcher 30s)
  E->>E: 2. Claim 5m lease + check org budget & RBAC
  E->>A: 3. dispatchStep(org: lh, ticket, role)
  A->>O: 4. RPC worktree.create + agent.launch / bots.groups.send
  O->>G: 5. Worker opens PR, CI runs
  G->>E: 6. CI green webhook / gh poll (quibo-engine)
  O-->>E: 7. agent-hooks: tester PASS, review OK
  E->>Y: 8. Open merge gate + Needs-you Slack route
  M->>Y: 9. Approve (RBAC-signed)
  Y->>E: 10. Store signed approval in Postgres
  E->>G: 11. Merge PR
  E->>N: 12. Set status Done
```

## 4. Multi-machine over Tailscale

```mermaid
flowchart LR
  subgraph MB["MacBook"]
    UI["Quibo.app plugin UI"]
    LO["orcad local (optional)"]
  end
  TS(["Tailscale network<br/>encrypted, no Orca cloud relay needed"])
  subgraph MM["Mac mini (awake 24/7)"]
    QE["quibo-engine :7741 / :7742"]
    PG[("Postgres 17")]
    OD["orcad headless (lh-prod / qb-personal)<br/>100.110.82.11"]
  end
  UI -->|HTTP / WS| TS
  LO -.->|remote runner| TS
  TS -->|Quibo API| QE
  TS -->|live terminals| OD
  QE -->|SQL + leases| PG
  QE -->|adapter RPC| OD
```

## 5. Data ownership

One owner per piece of data. Never two sources of truth.

| Domain | Owner | Store | Why |
|---|---|---|---|
| Orgs, members, roles, least-privilege RBAC, invites | quibo-engine | Postgres 17 | Replaces Orca's single-user model and full-access bot default |
| Factory tickets, flows (feature/bugfix/chore), leases | quibo-engine | Postgres 17 + Notion (LH) | Notion is LH's source of truth; Postgres holds claims and steps |
| Human gates (spec, merge, deploy) and audit | quibo-engine | Postgres 17 (signed events) | Each approval is tied to Omar's identity |
| Per-org budgets and spend caps | quibo-engine | Postgres 17 | Adds hard org/ticket caps on top of Orca's quota auto-switch |
| Workflows, roles, skills, rules | Git (org-config) | Git repo + DB copy | Git + DB hybrid |
| Per-org Bots (`SOUL.md`/`MEMORY.md`), automations, worktrees, terminals | Orca (one profile per org) | `profiles/<id>/` SQLite + bot folders | Isolated per org without editing Orca core |
| Claude accounts, quotas, auto-switch | Orca (`claude-accounts`, `rate-limits`) | Orca profile | Reused as-is; Quibo reads usage for org limits |
| Browser E2E and AI Vault | Orca | Local profile state | Reused for LH testers and KB search |

## 6. Adapter contract

All Quibo ↔ Orca traffic goes through `src/packages/quibo-engine/src/orca-adapter/`. Every call takes an `orgId`, resolves its isolated Orca profile (`lh-prod` or `qb-personal`), and passes through the **least-privilege RBAC guard** before touching `orcad`.

| Quibo operation | Verified Orca RPC method(s) | Orca path |
|---|---|---|
| Create / activate / sleep worktree | `worktree.create`, `worktree.activate`, `worktree.sleep` | `src/main/runtime/rpc/methods/workspaces/` |
| Launch worker, tester, reviewer | `agent.launch`, `terminal.create`, `terminal.wait` | `src/main/runtime/rpc/methods/agent-launch/`, `terminal/` |
| Manage per-org Orca Bots | `bots.groups.list`, `create`, `send`, `stop`, `read`, `delete` | `src/main/runtime/rpc/methods/orchestration/` |
| Manage per-org automations | `automation.list`, `create`, `update`, `delete`, `runNow`, `runs` | `src/main/runtime/rpc/methods/automations/` |
| Sub-agents / gates (optional) | `orchestration.run`, `runStop`, `gateCreate`, `gateResolve`, `gateList` | `src/main/runtime/rpc/methods/orchestration/` |
| Accounts & quota auto-switch | `accounts.listData`, `accounts.selectData`, `accounts.useClaudeResetGrant` | `src/main/runtime/rpc/methods/accounts/` |
| Live agent state & questions | `agent-hooks` events | `src/main/agent-hooks/` |

## 7. Least-privilege RBAC (replacing full-access bot default)

| Caller / Role | Allowed operations | Blocked by default |
|---|---|---|
| External / Slack unverified user | None (denied) | Everything |
| `viewer` / `slack-member` | Read status, list org tickets/bots | Launching agents, editing automations, approving gates |
| `member` / `bot-worker` | Read + `worktree.create`, `agent.launch`, `bots.groups.send` inside own org only | Cross-org access, deleting bots/automations, human gates |
| `owner` (Omar) | All org operations + signed human gates (`spec`, `merge`, `deploy`) | Cross-org access unless explicitly switching org |

## 8. Zero Orca Cloud rule (decided 2026-12-22)

Orca stays **signed out of Orca Cloud** (`connector-cloud`) on every profile. Slack (Socket Mode), GitHub events/PR watching (our GitHub App or `gh`), and webhooks (our own endpoint over Tailscale) are all handled by `quibo-engine`. The adapter enforces a `no-orca-cloud` guard. See [CLOUD-RELAY-SPIKE.md](./CLOUD-RELAY-SPIKE.md) and [SLACK-SOCKET-MODE.md](./SLACK-SOCKET-MODE.md).

## 9. Upstream sync strategy

- Orca core stays untouched (`upstream/main` merges cleanly).
- Adapter contract tests (`src/packages/quibo-engine/src/orca-adapter/contract.test.ts`) validate RPC method names, per-org profile isolation, and least-privilege RBAC after every upstream merge.
