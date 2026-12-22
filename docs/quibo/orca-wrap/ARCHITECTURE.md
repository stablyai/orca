# Orca wrap: final architecture

Rule: **Quibo decides, Orca executes.** New Quibo code lives in Quibo-owned paths and reaches Orca through thin hooks.

Orca's files are **not** unmodified on `main`: they carry the hooks, the Orca→Quibo name in some files, and older product edits. [Section 9](#9-the-wrapper-boundary-on-main) describes the real boundary and the rules. The other sections describe the target design, not necessarily what `main` does today.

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
    subgraph Orca["Inner core: Orca (thin hooks only, per-org profiles)"]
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

| Domain                                                                  | Owner                                   | Store                                 | Why                                                             |
| ----------------------------------------------------------------------- | --------------------------------------- | ------------------------------------- | --------------------------------------------------------------- |
| Orgs, members, roles, least-privilege RBAC, invites                     | quibo-engine                            | Postgres 17                           | Replaces Orca's single-user model and full-access bot default   |
| Factory tickets, flows (feature/bugfix/chore), leases                   | quibo-engine                            | Postgres 17 + Notion (LH)             | Notion is LH's source of truth; Postgres holds claims and steps |
| Human gates (spec, merge, deploy) and audit                             | quibo-engine                            | Postgres 17 (signed events)           | Each approval is tied to Omar's identity                        |
| Per-org budgets and spend caps                                          | quibo-engine                            | Postgres 17                           | Adds hard org/ticket caps on top of Orca's quota auto-switch    |
| Workflows, roles, skills, rules                                         | Git (org-config)                        | Git repo + DB copy                    | Git + DB hybrid                                                 |
| Per-org Bots (`SOUL.md`/`MEMORY.md`), automations, worktrees, terminals | Orca (one profile per org)              | `profiles/<id>/` SQLite + bot folders | Isolated per org by Orca's own profiles                         |
| Claude accounts, quotas, auto-switch                                    | Orca (`claude-accounts`, `rate-limits`) | Orca profile                          | Reused as-is; Quibo reads usage for org limits                  |
| Browser E2E and AI Vault                                                | Orca                                    | Local profile state                   | Reused for LH testers and KB search                             |

## 6. Adapter contract

The target is that all engine ↔ Orca traffic goes through `src/packages/quibo-engine/src/orca-adapter/`. On `main` today it does not:

- The adapter's `orcad` link is off unless `QUIBO_ORCAD_LINK_ENABLED=1` or `options.orcadLink.enabled` is set (`orca-adapter/engine-link-config.ts`).
- The engine's worker runner calls the app's CLI instead (`src/packages/quibo-engine/src/runner/orca/orca-cli.ts`), and so does the factory plugin (`src/packages/quibo/src/adapters/orca.ts`).
- Quibo modules inside the app (section 9) run in Orca's own processes and do not use the adapter.

Every adapter call takes an `orgId`, resolves its isolated Orca profile (`lh-prod` or `qb-personal`), and passes through the **least-privilege RBAC guard** before touching `orcad`.

| Quibo operation                    | Verified Orca RPC method(s)                                                | Orca path                                                 |
| ---------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------- |
| Create / activate / sleep worktree | `worktree.create`, `worktree.activate`, `worktree.sleep`                   | `src/main/runtime/rpc/methods/workspaces/`                |
| Launch worker, tester, reviewer    | `agent.launch`, `terminal.create`, `terminal.wait`                         | `src/main/runtime/rpc/methods/agent-launch/`, `terminal/` |
| Manage per-org Orca Bots           | `bots.groups.list`, `create`, `send`, `stop`, `read`, `delete`             | `src/main/runtime/rpc/methods/orchestration/`             |
| Manage per-org automations         | `automation.list`, `create`, `update`, `delete`, `runNow`, `runs`          | `src/main/runtime/rpc/methods/automations/`               |
| Sub-agents / gates (optional)      | `orchestration.run`, `runStop`, `gateCreate`, `gateResolve`, `gateList`    | `src/main/runtime/rpc/methods/orchestration/`             |
| Accounts & quota auto-switch       | `accounts.listData`, `accounts.selectData`, `accounts.useClaudeResetGrant` | `src/main/runtime/rpc/methods/accounts/`                  |
| Live agent state & questions       | `agent-hooks` events                                                       | `src/main/agent-hooks/`                                   |

## 7. Least-privilege RBAC (replacing full-access bot default)

| Caller / Role                    | Allowed operations                                                               | Blocked by default                                       |
| -------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------- |
| External / Slack unverified user | None (denied)                                                                    | Everything                                               |
| `viewer` / `slack-member`        | Read status, list org tickets/bots                                               | Launching agents, editing automations, approving gates   |
| `member` / `bot-worker`          | Read + `worktree.create`, `agent.launch`, `bots.groups.send` inside own org only | Cross-org access, deleting bots/automations, human gates |
| `owner` (Omar)                   | All org operations + signed human gates (`spec`, `merge`, `deploy`)              | Cross-org access unless explicitly switching org         |

## 8. Zero Orca Cloud rule (decided 2026-12-22)

Orca stays **signed out of Orca Cloud** (`connector-cloud`) on every profile. Slack (Socket Mode), GitHub events/PR watching (our GitHub App or `gh`), and webhooks (our own endpoint over Tailscale) are all handled by `quibo-engine`. The adapter enforces a `no-orca-cloud` guard. See [CLOUD-RELAY-SPIKE.md](./CLOUD-RELAY-SPIKE.md) and [SLACK-SOCKET-MODE.md](./SLACK-SOCKET-MODE.md).

## 9. The wrapper boundary on `main`

Quibo wraps Orca in four ways: its own folders, thin hooks in Orca files, a branding layer, and upstream syncs that are real merges. Numbers below compare Q-467 with upstream `4fe3b356d0d`, the last synced commit ([commands](#re-measure)).

### Quibo-owned paths

A path is Quibo-owned if it contains `quibo` or is in the list at the top of [`quibo-core-guard.mjs`](../../../config/scripts/quibo-core-guard.mjs) (mostly Notion, Factory and Library folders). The main ones:

| Area         | Paths                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Packages     | `src/packages/quibo/`, `src/packages/quibo-engine/`                                                                                         |
| Plugin       | `resources/plugins/launch/quibo.quibo-factory/`                                                                                             |
| Main process | `src/main/quibo/`, `src/main/quibo-control-room/`, `src/main/quibo-providers/`, `src/main/quibo-usage/` (bundled into the plugin, not main) |
| Shared       | `src/shared/quibo/`                                                                                                                         |
| Renderer     | `src/renderer/src/components/quibo-*/`, `src/renderer/src/i18n/quibo/`                                                                      |

### Hooks in Orca files

A hook is a few lines in an Orca file that import or register Quibo code. [`config/quibo-orca-hooks-allowlist.txt`](../../../config/quibo-orca-hooks-allowlist.txt) lists the Orca files a PR may change without an exception:

- **Shell:** `AppWorkspaceShell.tsx` mounts `QuiboWorkspaceHost` instead of Orca's layout, and `AppRootSurfaces.tsx` hides Orca's status bar. Setting `quibo.legacyShell` to `1` in local storage brings Orca's layout back.
- **RPC, IPC and preload:** register the `quibo.*` and `notion.*` methods, `quiboProviders:getStatus`, and the `notion` and `quiboProviders` APIs.
- **Plugin:** ships the factory plugin enabled, with a fixed capability list.
- **Package manifests:** `package.json` and `pnpm-lock.yaml`.

The allowlist does not name every hook. More than 150 changed Orca files import Quibo code and almost none of them are on it; many do so for branding. Changing one of those needs the `orca-core-touch-ok` label.

### Branding

Orca files keep upstream's text, and the Quibo name is added when text is shown. See [BRANDING.md](../BRANDING.md).

### Known leftovers

`main` still changes 584 upstream files and deletes 3.

- **Name only.** 105 differ only by the Orca→Quibo name, 54 of them in `src/renderer/`; many of those are tests that expect branded output.
- **Other edits.** The other 479 hold the hooks, build config and product changes. Some keep Quibo logic inline, so they are not thin hooks.
- **Workflows.** Every upstream workflow file matches upstream, except two that are deleted here: `ci-typecheck-cache.yml` and `ci-cache-warmup-unit-transforms.yml`. New workflow files start enabled, and both would run on pushes to `main`. Upstream's other workflows are disabled in the repo's Actions settings, except `claude-keychain.yml`.

### Rules

1. **Upstream syncs are real merges with two parents, never squashed or rebased.** Follow [UPSTREAM-SYNC.md](../UPSTREAM-SYNC.md). GitHub also allows squash and rebase on this repo, so nothing enforces this.
2. **New code goes in Quibo-owned paths.** If Orca must call it, add a hook and keep the logic on the Quibo side.
3. **Other Orca files stay as they are.** The `orca-boundary` job in `quibo-ci.yml` fails a PR that changes or adds files outside Quibo-owned paths and the allowlist, unless it has the `orca-core-touch-ok` label. See [GIT.md](../GIT.md#keeping-the-fork-mergeable).
4. **Leftovers only shrink.** Move logic out to Quibo-owned paths when you work on one of those files.

After every sync, `src/packages/quibo-engine/src/orca-adapter/contract.test.ts` checks that the RPC method names the adapter uses still exist in Orca. `isolation-rbac.test.ts`, next to it, covers org isolation and RBAC. Both run in `quibo-ci`.

### Re-measure

```sh
BASE=4fe3b356d0d   # last synced upstream commit

# Upstream files changed (M) or deleted (D) by Quibo
git diff --no-renames --diff-filter=MD --name-status $BASE HEAD | cut -f1 | sort | uniq -c

# Upstream workflows that differ
git diff --name-status --diff-filter=MD $BASE HEAD -- .github/workflows

# The same check CI runs, on committed work
node config/scripts/verify-quibo-orca-boundary.mjs origin/main
```

The name-only count compares each changed file after treating "Quibo" and "Orca" as the same word and ignoring case in the name, whitespace, commas, parentheses and "a"/"an". A file counts as importing Quibo code if it gained an import from a Quibo, Notion, Factory or Library path.
