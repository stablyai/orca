# Orca wrap: phases and tasks

> **Status: mostly done (checked on 23 December 2026).** The table below says where each task stands. The phase tables after it are the original plan, kept for their goals and acceptance checks. The IDs were placeholders: tickets and pull requests with the same numbers can be about something else.

| ID                  | State                              | What is left                                                                                             |
| ------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Q-400               | Done                               | Nothing                                                                                                  |
| Q-401               | Open                               | Remove the unused app copy in `~/Applications`                                                           |
| Q-402, Q-403, Q-404 | Done                               | Nothing                                                                                                  |
| Q-405               | Done                               | Nothing                                                                                                  |
| Q-406               | Code done, not used for agent runs | The adapter link is off unless `QUIBO_ORCAD_LINK_ENABLED=1`; the canary ticket has not been run          |
| Q-407, Q-408, Q-409 | Engine part done                   | Use with the LH organisation is paused                                                                   |
| Q-410               | Not started                        | For LH testers, paused                                                                                   |
| Q-411               | Replaced                           | The approved UI v3 is part of the app shell instead of a plugin                                          |
| Q-412               | Code done, off                     | Needs Slack app tokens before it can be switched on                                                      |
| Q-413               | Paused                             | Waits for the owner's decision on running LH tickets                                                     |
| Q-414               | Partly done                        | Two Macs share tickets and sessions; running agents on the MacBook is still off (`QUIBO_MACBOOK_RUNNER`) |
| Q-415               | Not confirmed                      | Approving a gate from the phone over Tailscale has not been tried                                        |
| Q-416, Q-417        | Later                              | Not for building now; goals exist as records only                                                        |

Constraints: Mac mini 16 GB RAM (max 5 Quibo workers, free RAM > 30%), Omar's human gates (approves specs, merges, deploys), Notion is LH's source of truth, Git + DB hybrid config.

Goal: no new edits to Orca core beyond thin hooks. "No new core edits" in the acceptance checks below means this goal; it does not mean Orca is unmodified today. See [the wrapper boundary](./ARCHITECTURE.md#9-the-wrapper-boundary-on-main) for the current state.

```mermaid
flowchart LR
  P0["Phase 0<br/>Cleanup"] --> P1["Phase 1<br/>orcad + adapter + RBAC + spike"] --> P2["Phase 2<br/>Profiles, org limits, Notion"] --> P3["Phase 3<br/>Plugin UI + Needs-you Slack + E2E"] --> P4["Phase 4<br/>Multi-machine + mobile"] --> P5["Phase 5 (later)<br/>Goal-based agents"]
```

## Phase 0: Cleanup

| ID (proposed) | Goal                                                                                              | Paths                                                   | Acceptance check                                                                | Estimate | Depends on |
| ------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------- | -------- | ---------- |
| Q-400         | Stop and clean the 14 stray Orca test daemons in `/private/tmp/qv-*` (~450 MB RAM)                | `launchd dev.quibo.app.terminal.*`, `/private/tmp/qv-*` | `ps` shows only the real `/Applications/Quibo.app` daemon; free RAM > 50%       | 0.2 d    | —          |
| Q-401         | Remove the stray `~/Applications/Quibo.app` test build without touching `/Applications/Quibo.app` | `~/Applications/Quibo.app`                              | Only `/Applications/Quibo.app` exists; `com.quibo.engine` (:7741/:7742) healthy | 0.1 d    | —          |

## Phase 1: orcad + thin adapter + least-privilege RBAC + cloud-relay spike

| ID (proposed)                                              | Goal                                                                                                                   | Paths                                                                                | Acceptance check                                                                                                      | Estimate | Depends on   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | -------- | ------------ |
| Q-402                                                      | Cloud-relay spike: verify running Orca Bots & `orcad` over Tailscale without Orca cloud                                | `docs/quibo/orca-wrap/CLOUD-RELAY-SPIKE.md`                                          | Written findings with code paths and Slack Socket Mode vs `connector-cloud` options (**done**)                        | 0.5 d    | —            |
| Q-403 (done, PR #398)                                      | Create thin RPC adapter + org-to-profile registry + least-privilege RBAC guard in `quibo-engine`                       | `src/packages/quibo-engine/src/orca-adapter/`                                        | Typed adapter covers bots, automations, workspaces, agent-launch, accounts, orchestration; default-deny RBAC enforced | 1.5 d    | Q-402        |
| Q-404 (done, PR #398)                                      | Add contract & isolation tests (Org A cannot see/act on Org B's bots or automations; RBAC blocks unprivileged callers) | `src/packages/quibo-engine/src/orca-adapter/*.test.ts`                               | `pnpm test` passes in CI and guards `upstream/main` syncs                                                             | 0.5 d    | Q-403        |
| Q-405 (launchd templates + runtime profiles done, PR #429) | Run `orcad` headless as a `launchd` service per profile on the Mac mini pinned to Tailscale                            | `src/main/orcad/host-runtime/orcad-runtime-rpc.ts`, `docs/quibo/ENGINE-SETUP.md`     | WebSocket RPC answers on `100.110.82.11` with no Electron open; no new core edits                                     | 1 d      | Q-400, Q-403 |
| Q-406                                                      | Wire `quibo-engine` dispatcher/runner + `agent-hooks` to execute tickets via the adapter                               | `src/packages/quibo-engine/src/dispatcher/`, `src/packages/quibo-engine/src/runner/` | Canary `ET-99xx` creates worktree, runs agent via `orcad`, updates state via `agent-hooks` in < 2 s                   | 1.5 d    | Q-405        |

## Phase 2: Per-org profiles, usage limits, Notion trigger, browser & AI Vault (shrunk)

_Reused from Orca with zero rebuild: multi-account Claude quota auto-switch (`claude-accounts` + `rate-limits`) and Orca Bots runtime (`SOUL.md` + `MEMORY.md`)._

| ID (proposed)                        | Goal                                                                                                                                        | Paths                                                                                        | Acceptance check                                                                                        | Estimate | Depends on |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| Q-407 (engine done, PR #421)         | Configure isolated Orca profiles `lh-prod` (LH Lead Bot + LH Claude) and `qb-personal`                                                      | `src/main/orca-profiles/`, `src/packages/quibo-engine/src/org-config/`                       | LH and QB bots, automations, memory and Claude accounts stay strictly isolated                          | 1 d      | Q-406      |
| Q-408 (engine done, PR #421)         | Layer per-org usage limits & Postgres ticket budgets on top of Orca's quota auto-switch                                                     | `src/packages/quibo-engine/src/budget/`, `orca-adapter/accounts.ts`                          | Chores pause at 85% weekly quota; Omar notified at 90%; per-ticket caps enforced                        | 1 d      | Q-407      |
| Q-409 (Notion trigger done, PR #422) | Wire Notion task trigger (30 s) and GitHub PR/CI ingress in `quibo-engine` (GitHub App / `gh` + Tailscale webhook endpoint — no Orca Cloud) | `src/packages/quibo/src/tickets/notion-sync.ts`, `src/packages/quibo-engine/src/reconciler/` | Green CI starts tester/review in < 5 s; Notion status written back; Orca stays signed out of Orca Cloud | 1.5 d    | Q-407      |
| Q-410                                | Enable `orcad` agent browser for LH testers and expose `ai-vault-search` next to the KB                                                     | `src/main/orcad/browser-providers/`, `src/main/ai-vault-search/`                             | Tester runs headless E2E in worktree and queries past recipes in < 2 s                                  | 1 d      | Q-407      |

## Phase 3: Quibo UI as Orca plugin + Needs-you Slack routing + E2E (shrunk)

_Reused from Orca: chat/terminal panes, diff UI, and Bot threads._

| ID (proposed)                          | Goal                                                                                                                                                        | Paths                                                                              | Acceptance check                                                                                                | Estimate | Depends on |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| Q-411 (UI components done, PR #431)    | Package Home (Command Deck), Needs you, Tasks, Fleet Tree and Accounts as a bundled Orca plugin                                                             | `src/packages/quibo/src/panels/`, `src/main/plugins/`                              | `Quibo.app` loads Quibo UI from the plugin with no new core edits; org rail always visible                      | 2.5 d    | Q-408      |
| Q-412 (code done behind flag, PR #425) | Implement `quibo-engine` Slack Socket Mode ingress (see `SLACK-SOCKET-MODE.md`) mirroring Needs-you gates to `#lh-factory-alerts` with deny-by-default RBAC | `src/packages/quibo-engine/src/slack/`, `src/packages/quibo-engine/src/approvals/` | New gate reaches Slack in < 5 s over Socket Mode (zero Orca Cloud); approving requires Omar's signed RBAC check | 1.5 d    | Q-411      |
| Q-413                                  | Full E2E flow test with 3 LH canaries (`feature`, `bugfix`, `chore`) via LH Lead Bot in `lh-prod`                                                           | `docs/quibo/VALIDATION-E2E.md`                                                     | All 3 types reach merge gate unaided; mini <= 5 workers, free RAM > 30%                                         | 1 d      | Q-412      |

## Phase 4: Multi-machine and mobile

| ID (proposed)                               | Goal                                                                                                      | Paths                                                                 | Acceptance check                                                                       | Estimate | Depends on |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------- | ---------- |
| Q-414 (flag-gated groundwork done, PR #432) | Pair the MacBook as a second Tailscale host with a 2-worker cap                                           | `src/main/managed-server/`, `src/packages/quibo-engine/src/machines/` | All Machines shows Mac mini + MacBook and opens remote sessions over Tailscale         | 1.5 d    | Q-413      |
| Q-415                                       | Enable mobile direct Tailscale WS (no off-Tailscale Orca Cloud relay) to approve Needs you from the phone | `mobile/`                                                             | Phone connects over Tailscale directly to `quibo-engine` / `orcad` and approves a gate | 2 d      | Q-413      |

## Phase 5: Goal-based agents (later — not for building now)

_Depends on Phases 1–3._ Each organization can define a **Goal** (desired outcome, measurable metric, hard budget) owned by a long-running **Goal Bot** (an Orca Bot inside that org's isolated profile, e.g. `lh-prod`). The bot breaks the goal into Notion tickets, dispatches workers (worktree + PR), measures progress from CI, metrics and Notion, and loops until the goal is met or the budget is spent. All human gates stay unchanged: Omar approves specs, merges and deploys through **Needs you**.

```mermaid
flowchart LR
  G["Org Goal<br/>outcome + metric + budget"] --> GB["Goal Bot (Orca Bot in org profile)"]
  GB --> N["Create / update Notion tickets"]
  N --> W["Workers (worktree + PR)"]
  W --> NY["Needs you (Omar gates:<br/>spec, merge, deploy)"]
  NY --> M["Measure CI + metrics + Notion"]
  M -->|Not met & budget left| GB
  M -->|Met or budget used| D["Stop & report to Omar"]
```

| ID (proposed) | Goal                                                                                                         | Paths                                                                                   | Acceptance check                                                                                           | Estimate | Depends on |
| ------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| Q-416         | Define per-org Goal schema (outcome, metric, budget) in Postgres and link it to a dedicated Orca Goal Bot    | `src/packages/quibo-engine/src/goals/`, `orca-adapter/`                                 | Creating a Goal registers/configures a scoped Goal Bot in that org's profile with hard budget enforcement  | 2 d      | Q-413      |
| Q-417         | Implement Goal Bot measure-and-loop cycle (Notion tickets -> workers -> Needs-you gates -> CI/metrics check) | `src/packages/quibo-engine/src/goals/`, `src/packages/quibo/src/tickets/notion-sync.ts` | Goal Bot pauses automatically on Omar's gates and stops cleanly when metric is reached or budget hits 100% | 2.5 d    | Q-416      |
