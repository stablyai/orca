# Quibo: Build Backlog (18–25 Dec 2026)

Phased, PR-sized task backlog for building **Quibo** (`https://github.com/omarjesusperezortiz/quibo`), a public fork of `stablyai/orca` (MIT, v1.4.214) acting as the control app for Omar's multi-agent software factory (`Learning-Heroes/learning-heroes-ai`).

- **Total tasks:** 118 across 13 phases (0–12), plus Phase 13 (Q-322, Q-330–Q-339), Phase 14 (Q-340–Q-363) and Phase 15 (Q-364–Q-373)
- **Usable MVP (~21 Dec):** 26 tasks (`Q-001, Q-002, Q-003, Q-004, Q-005, Q-006, Q-008, Q-012, Q-013, Q-014, Q-015, Q-016, Q-018, Q-022, Q-023, Q-024, Q-025, Q-026, Q-032, Q-033, Q-034, Q-035, Q-036, Q-043, Q-044, Q-045`)
- **Autonomous tasks:** 110
- **Tasks needing Omar:** 8 (`Q-004, Q-027, Q-058, Q-086, Q-093, Q-094, Q-103, Q-118`)
- **Scope rules:** Everything in English. Local unsigned builds only (no Apple Developer account, no code signing/notarization, no paid certificates). Mobile app/view is out of scope for now (future note only). Mac mini 16 GB RAM budget; no Docker, no LangChain, no Temporal; no AGPL code.

## Phase Dependency Diagram

```mermaid
flowchart LR
  P0["Phase 0: Setup, CI & Rebrand<br/>11 tasks · MVP"]
  P1["Phase 1: Engine Bridge<br/>10 tasks · MVP"]
  P2["Phase 2: Tickets Kanban<br/>10 tasks · MVP"]
  P3["Phase 3: Sessions & Agents<br/>11 tasks · MVP"]
  P4["Phase 4: Messaging Inbox<br/>9 tasks · MVP"]
  P5["Phase 5: Diff & Comments<br/>9 tasks"]
  P6["Phase 6: Factory Panels<br/>9 tasks"]
  P7["Phase 7: Persistent PTYs<br/>8 tasks"]
  P8["Phase 8: Accounts & Costs<br/>9 tasks"]
  P9["Phase 9: Alerts & Slack<br/>8 tasks"]
  P10["Phase 10: Remote & Sync<br/>9 tasks"]
  P11["Phase 11: Local Builds<br/>6 tasks"]
  P12["Phase 12: QA, Docs & v0.1<br/>9 tasks"]

  P0 --> P1
  P0 --> P11
  P1 --> P2
  P1 --> P3
  P1 --> P4
  P1 --> P6
  P2 --> P5
  P3 --> P5
  P4 --> P5
  P3 --> P7
  P3 --> P8
  P4 --> P9
  P8 --> P9
  P1 --> P10
  P7 --> P10
  P5 --> P12
  P6 --> P12
  P7 --> P12
  P8 --> P12
  P9 --> P12
  P10 --> P12
  P11 --> P12
```

## Real Orca Structure Relied On

- **Workspace packages (`pnpm-workspace.yaml`):** `src/packages/*` is already a workspace glob (currently `@orca/process-host` in `src/packages/process-host`) and respects Orca's root allowlist. Quibo's shared bridge, adapters, and contracts live in `src/packages/quibo`.
- **Plugin system (`src/main/plugins/`, `docs/reference/plugin-*.md`):** Manifest v2 (`orca-plugin.json`), Host API 1.10 (`trusted-worker` + declarative `ui: "components"` TSX panels), auto-bootstrapped via `src/main/plugins/bootstrap/plugin-bundled-bootstrap.ts` and mounted in `src/renderer/src/components/right-sidebar/plugin-panels`.
- **Reusable Orca subsystems:** Persistent PTY daemon (`src/main/daemon/`), inline diff comments (`src/renderer/src/components/diff-comments/`), multi-provider accounts & usage (`src/main/claude-accounts/`, `cursor-accounts/`, `codex-accounts/`, `grok-accounts/`, `claude-usage/`), OS Keychain (`src/main/macos-keychain/`, `linux-secret-service/`), SSH & port forwarding (`src/main/ssh/`), and Electron Builder config (`config/electron-builder.config.cjs`).
- **Checks (`AGENTS.md`):** Use `pnpm tc:node|tc:web|tc:cli` (never raw `tsc`), `pnpm check:changed`, `oxlint`, `oxfmt`, `vitest`, and `ORCA_BACKGROUND_LAUNCH=1` for hidden CDP UI checks.

## MVP Scope (~21 Dec — 26 Tasks)

- **Q-001** (P0): Add upstream remote (stablyai/orca) and document branch strategy in docs/quibo/GIT.md
- **Q-002** (P0): Scaffold src/packages/quibo workspace package (matches pnpm-workspace.yaml src/packages/* allowlist)
- **Q-003** (P0): Create bundled Quibo plugin skeleton in resources/plugins/quibo-factory with orca-plugin.json (manifest v2, trusted-worker)
- **Q-004** (P0): Minimal rebrand in config/electron-builder.config.cjs (productName: Quibo, appId: dev.quibo.app) and placeholder icon/logo in resources/
- **Q-005** (P0): Add quibo CLI bin alias alongside orca in package.json (pointing to ./out/cli/index.js)
- **Q-006** (P0): Add GitHub Actions CI workflow .github/workflows/quibo-ci.yml for src/packages/quibo and bundled plugins
- **Q-008** (P0): Define workspace.json hub schema in src/packages/quibo/src/hub/schema.ts (Haive idea #4: engine vs hub separation)
- **Q-012** (P1): Build typed MCP client in src/packages/quibo/src/bridge/mcp-client.ts (stdio + HTTP transport)
- **Q-013** (P1): Build ticket.py CLI wrapper in src/packages/quibo/src/bridge/ticket-cli.ts using @orca/process-host (src/packages/process-host)
- **Q-014** (P1): Build read-only Postgres client in src/packages/quibo/src/bridge/pg-reader.ts for factory DB (tickets, messages, events)
- **Q-015** (P1): Define Haive-inspired host adapter contract (factory host <verb>) in src/packages/quibo/src/bridge/host-contract.ts
- **Q-016** (P1): Implement engine health probe (Postgres, MCP server, dispatcher, DBOS serve.py, green-watch) in src/packages/quibo/src/bridge/health.ts
- **Q-018** (P1): Add hub switcher discovering workspace.json (upward walk + `~/.config/factory/hub` fallback, idea from `haive-code-factory/bin/lib/hub.sh`)
- **Q-022** (P2): Register Quibo Kanban declarative TSX panel (ui: components) in resources/plugins/quibo-factory/orca-plugin.json
- **Q-023** (P2): Implement Postgres tickets query + column mapper (queued, spec, in-progress, review, done) in plugin worker
- **Q-024** (P2): Build ticket card layout showing ID, title, workflow badge, assigned worker, PR link, and token/cost pill
- **Q-025** (P2): Add search input and filters by workflow, owner, and status (All / Active / Needs Omar / Canary ET-99xx)
- **Q-026** (P2): Build ticket detail drawer showing spec summary, PR status, assigned agent, and events timeline from Postgres events table
- **Q-032** (P3): Implement Factory Droid 3-panel layout preset (left: sessions/tickets, center: active agent, right: diff/panels)
- **Q-033** (P3): Build herdr adapter in src/packages/quibo/src/adapters/herdr.ts implementing factory host contract (swappable seat idea from `haive-code-factory/bin/host` + `bin/lib/hosts`)
- **Q-034** (P3): Build pinned Architect session card (wGB:p3 / architect role) showing active workers (x/10), queue depth, and last wake time
- **Q-035** (P3): Build live Worker list supporting up to 10 parallel workers with role, ticket ID, model/provider, runtime, and status dot
- **Q-036** (P3): Add token & context meter per session with amber warning at 250k and red alert at 300k tokens + one-click Compact button
- **Q-043** (P4): Create Quibo Inbox panel reading Postgres messages table via pg-reader and MCP check_inbox
- **Q-044** (P4): Build threaded conversation view grouped by ticket ID or agent pair with markdown rendering
- **Q-045** (P4): Add compose and reply bar calling MCP send_message / reply (never herdr agent prompt)

## Tasks Requiring Omar (8 Tasks)

| ID    | Phase | Task                                                                                                                                                    | Why Omar is needed                                                     |
| ----- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Q-004 | P0    | Minimal rebrand in config/electron-builder.config.cjs (productName: Quibo, appId: dev.quibo.app) and placeholder icon/logo in resources/                | Approve final Quibo icon/logo (placeholder SVG ships autonomously)     |
| Q-027 | P2    | Add guarded ticket actions (approve spec, close) calling ticket.py: autonomous only for synthetic ET-99xx canaries, gated confirmation for real tickets | Real Learning Heroes ticket spec approvals & closes stay gated on Omar |
| Q-058 | P5    | Add 'Request Changes' (sends bundle to worker) and 'Approve & Merge' buttons (real-ticket merges gated on Omar)                                         | Real-ticket PR approvals and merges stay gated on Omar                 |
| Q-086 | P8    | Link Omar's personal Claude (3 accounts), Cursor, and Grok credentials into macOS Keychain via Quibo Accounts UI                                        | Omar signs in / enters personal account credentials locally            |
| Q-093 | P9    | Supply Slack Bot token and channel IDs in Keychain and enable QUIBO_SLACK_ENABLED=1 (when ready)                                                        | Requires Omar's Slack app token and channel approval                   |
| Q-094 | P9    | Review and optionally register GitHub App manifest on GitHub (not required for MVP; gh CLI covers local use)                                            | Optional external GitHub App registration — Omar only                  |
| Q-103 | P10   | Approve SSH keys and Tailscale ACL tags for any additional remote runner machines beyond the Mac mini                                                   | Omar approves SSH keys / Tailscale ACLs for remote machines            |
| Q-118 | P12   | Build local v0.1.0-local unsigned release artifact and present Week-1 demo summary to Omar                                                              | Omar reviews Week-1 demo and approves next milestone / optional rename |

## Phase 0 — Repo Setup, CI, Upstream Sync & Rebrand

Isolate Quibo code in src/packages/quibo + bundled plugins so weekly stablyai/orca merges stay clean.

| ID    | Task                                                                                                                                                                            | Done when                                                                                                                | Depends on | Size |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------- | ---- |
| Q-001 | **[MVP]** Add upstream remote (stablyai/orca) and document branch strategy in docs/quibo/GIT.md                                                                                 | git remote -v shows origin (quibo) and upstream (stablyai/orca); main tracks origin/main                                 | —          | S    |
| Q-002 | **[MVP]** Scaffold src/packages/quibo workspace package (matches pnpm-workspace.yaml src/packages/* allowlist)                                                                  | pnpm --filter @quibo/core build and typecheck succeed via tsrs without touching repo root allowlist                      | Q-001      | S    |
| Q-003 | **[MVP]** Create bundled Quibo plugin skeleton in resources/plugins/quibo-factory with orca-plugin.json (manifest v2, trusted-worker)                                           | Plugin validates via orca plugin validate and loads via src/main/plugins/bootstrap/plugin-bundled-bootstrap.ts           | Q-002      | M    |
| Q-004 | **[MVP]** **[Needs Omar]** Minimal rebrand in config/electron-builder.config.cjs (productName: Quibo, appId: dev.quibo.app) and placeholder icon/logo in resources/             | Dev app window title, tray and about dialog show Quibo; MIT copyright for Stably AI preserved in LICENSE                 | Q-001      | S    |
| Q-005 | **[MVP]** Add quibo CLI bin alias alongside orca in package.json (pointing to ./out/cli/index.js)                                                                               | pnpm run build:cli && ./out/cli/index.js --version works under quibo alias                                               | Q-001      | S    |
| Q-006 | **[MVP]** Add GitHub Actions CI workflow .github/workflows/quibo-ci.yml for src/packages/quibo and bundled plugins                                                              | PRs run pnpm tc:node, pnpm tc:web, pnpm tc:cli, oxlint, and vitest on changed Quibo files                                | Q-002      | S    |
| Q-007 | Add weekly upstream sync GitHub Action (.github/workflows/upstream-sync.yml) opening a draft PR from stablyai/orca main                                                         | Manual workflow_dispatch creates a clean sync PR with conflict summary                                                   | Q-001      | S    |
| Q-008 | **[MVP]** Define workspace.json + workspace.local.json hub merge schema in src/packages/quibo/src/hub/schema.ts (idea from `haive-code-factory/bin/lib/hub.sh`, `bin/hub-init`) | Validator parses hub paths, deep-merges machine-local overrides, Postgres DSN ref, MCP endpoint, and host adapter config | Q-002      | S    |
| Q-009 | Add core-touch guard script (config/scripts/quibo-core-guard.mjs) reporting any diffs outside src/packages/quibo and resources/plugins/quibo-*                                  | Script lists touched Orca core files and exits non-zero if unapproved core files grow                                    | Q-002      | S    |
| Q-010 | Add local background dev launcher script (ORCA_BACKGROUND_LAUNCH=1) for agent-driven CDP verification                                                                           | Script launches hidden Electron renderer with CDP port open and never steals macOS/Linux focus                           | Q-003      | S    |
| Q-011 | Keep upstream MIT LICENSE intact and add NOTICE.md crediting Stably AI (Orca) and inspiration references (vibe-kanban, Droi)                                                    | LICENSE unchanged; NOTICE.md passes license review with zero AGPL code imported                                          | Q-001      | S    |

## Phase 1 — Engine Bridge (MCP Client, CLI Wrapper, Health)

Talk to learning-heroes-ai strictly over MCP, CLI, and read-only Postgres — never importing Python engine code.

| ID    | Task                                                                                                                                                                                                       | Done when                                                                                                                       | Depends on   | Size |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-012 | **[MVP]** Build typed MCP client in src/packages/quibo/src/bridge/mcp-client.ts (stdio + HTTP transport)                                                                                                   | Calls send_message, check_inbox, ack, reply, and check --wait against mock and live MCP servers                                 | Q-002        | M    |
| Q-013 | **[MVP]** Build ticket.py CLI wrapper in src/packages/quibo/src/bridge/ticket-cli.ts using @orca/process-host (src/packages/process-host)                                                                  | Runs tools/ticket/ticket.py list/show/status with strict arg escaping, timeout, and typed JSON output                           | Q-002        | M    |
| Q-014 | **[MVP]** Build read-only Postgres client in src/packages/quibo/src/bridge/pg-reader.ts for factory DB (tickets, messages, events)                                                                         | Connects via Keychain/.env DSN, runs parameterized SELECTs with 2s timeout and max 3 pooled connections                         | Q-008        | M    |
| Q-015 | **[MVP]** Define host adapter contract (`factory host <verb>`: where, agents, start, tell, seats, wait, focus) in src/packages/quibo/src/bridge/host-contract.ts (idea from `haive-code-factory/bin/host`) | Standardizes read-only where probe plus agent/seat verbs and neutral FACTORY_SEAT/FACTORY_PANE metadata behind one TS interface | Q-008        | S    |
| Q-016 | **[MVP]** Implement engine health probe (Postgres, MCP server, dispatcher, DBOS serve.py, green-watch) in src/packages/quibo/src/bridge/health.ts                                                          | Returns per-component status (ok/degraded/down) and latency in <500ms                                                           | Q-012, Q-014 | S    |
| Q-017 | Surface engine health indicator in Orca status bar via src/main/plugins/status-bar                                                                                                                         | Status bar dot + tooltip updates every 15s and opens health detail popover on click                                             | Q-003, Q-016 | S    |
| Q-018 | **[MVP]** Add hub switcher discovering workspace.json (upward walk + `~/.config/factory/hub` fallback, idea from `haive-code-factory/bin/lib/hub.sh`)                                                      | Switching active hub rebinds Postgres DSN, CLI root, and MCP endpoint cleanly without restarting Quibo                          | Q-008, Q-014 | M    |
| Q-019 | Add offline/degraded banner and automatic exponential-backoff reconnect for Postgres and MCP                                                                                                               | Stopping Postgres or MCP shows clear non-blocking banner and auto-recovers within 10s of restart                                | Q-016        | S    |
| Q-020 | Build deterministic fixture bridge (src/packages/quibo/src/bridge/fixtures.ts) with synthetic ET-99xx tickets and agents                                                                                   | QUIBO_FIXTURE_MODE=1 renders full UI with zero live Postgres or Mac mini dependency                                             | Q-012, Q-014 | S    |
| Q-021 | Write vitest suite for bridge parsers, CLI argument escaping, and DSN redaction                                                                                                                            | Tests fail if shell injection or secret leakage is introduced; pass in <3s                                                      | Q-013, Q-014 | S    |

## Phase 2 — Tickets Kanban (Postgres)

vibe-kanban-inspired ticket board reading Postgres factory DB in real time, with deterministic phase columns.

| ID    | Task                                                                                                                                                                     | Done when                                                                                                        | Depends on   | Size |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-022 | **[MVP]** Register Quibo Kanban declarative TSX panel (ui: components) in resources/plugins/quibo-factory/orca-plugin.json                                               | Kanban panel opens in Orca right sidebar / main pane and follows light/dark theme tokens                         | Q-003        | S    |
| Q-023 | **[MVP]** Implement Postgres tickets query + column mapper (queued, spec, in-progress, review, done) in plugin worker                                                    | Cards render in deterministic factory phase columns matching ticket.py state machine                             | Q-014, Q-022 | M    |
| Q-024 | **[MVP]** Build ticket card layout showing ID, title, workflow badge, assigned worker, PR link, and token/cost pill                                                      | Card renders cleanly at 1280px and 900px without text clipping or overflow                                       | Q-023        | S    |
| Q-025 | **[MVP]** Add search input and filters by workflow, owner, and status (All / Active / Needs Omar / Canary ET-99xx)                                                       | Filtering 200+ tickets updates board in <50ms                                                                    | Q-023        | S    |
| Q-026 | **[MVP]** Build ticket detail drawer showing spec summary, PR status, assigned agent, and events timeline from Postgres events table                                     | Clicking any card opens detail drawer with chronological events and clickable PR URL                             | Q-024        | M    |
| Q-027 | **[Needs Omar]** Add guarded ticket actions (approve spec, close) calling ticket.py: autonomous only for synthetic ET-99xx canaries, gated confirmation for real tickets | ET-99xx action executes immediately; real ticket shows Omar-approval gate and never fires without explicit click | Q-013, Q-026 | M    |
| Q-028 | Wire Postgres LISTEN/NOTIFY subscription for live ticket updates with 10s polling fallback                                                                               | External ticket.py state change appears on Kanban within 1s without manual reload                                | Q-023        | M    |
| Q-029 | Add 'Open Worktree' button on ticket cards jumping to the ticket's Orca git workspace                                                                                    | Clicking button focuses existing Orca worktree or offers to open it via workspace host API                       | Q-024        | S    |
| Q-030 | Add per-workflow AUTO_CLOSE indicator badge on ticket cards (matching Omar's per-workflow auto-close rule)                                                               | Badge shows whether ticket's workflow has AUTO_CLOSE enabled or manual close required                            | Q-024        | S    |
| Q-031 | Add Kanban component fixture and verify screenshot via pnpm fixtures:shot                                                                                                | Fixture renders seeded 15-ticket board cleanly in both light and dark modes                                      | Q-020, Q-026 | S    |

## Phase 3 — Sessions & Agents View (Herdr Adapter, Architect, Workers)

Factory Droid 3-panel layout with herdr isolated as an adapter, pinned Architect, up to 10 workers, and 300k token compact control.

| ID    | Task                                                                                                                                                                                    | Done when                                                                                                     | Depends on   | Size |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-032 | **[MVP]** Implement Factory Droid 3-panel layout preset (left: sessions/tickets, center: active agent, right: diff/panels)                                                              | Selecting 'Quibo Factory' layout arranges Orca sidebar, center pane, and right-sidebar cleanly                | Q-003        | M    |
| Q-033 | **[MVP]** Build herdr adapter in src/packages/quibo/src/adapters/herdr.ts implementing factory host contract (swappable seat idea from `haive-code-factory/bin/host` + `bin/lib/hosts`) | Lists live herdr panes (agent name, pane ID, cwd, alive/idle) with zero herdr logic leaking into UI           | Q-015        | M    |
| Q-034 | **[MVP]** Build pinned Architect session card (wGB:p3 / architect role) showing active workers (x/10), queue depth, and last wake time                                                  | Architect stays pinned at top of left session list and clicks straight into its live pane                     | Q-032, Q-033 | S    |
| Q-035 | **[MVP]** Build live Worker list supporting up to 10 parallel workers with role, ticket ID, model/provider, runtime, and status dot                                                     | All active workers appear grouped by status (running, waiting, idle, error) and update live                   | Q-033        | M    |
| Q-036 | **[MVP]** Add token & context meter per session with amber warning at 250k and red alert at 300k tokens + one-click Compact button                                                      | Meter displays exact token count / context %; clicking Compact dispatches handoff/compact command via MCP/CLI | Q-034, Q-035 | M    |
| Q-037 | Add Pause / Resume / Stop worker actions with confirmation dialog and audit log entry                                                                                                   | Actions route through factory host contract and update worker state within 2s                                 | Q-035        | S    |
| Q-038 | Add session search and role filter (architect, worker, tester, coordinator, retro) reusing src/renderer/src/components/session-search                                                   | Typing ticket ID or role filters sessions immediately                                                         | Q-035        | S    |
| Q-039 | Wire Chat UI <-> Raw Terminal toggle for factory sessions reusing Orca's native Chat/Terminal switch                                                                                    | Switching between structured chat view and raw PTY preserves session state and scrollback                     | Q-034        | M    |
| Q-040 | Add idle-session detector (>20 min idle) with bulk 'Close idle workers' helper                                                                                                          | Idle workers highlight with duration; bulk action closes only confirmed idle sessions                         | Q-035        | S    |
| Q-041 | Add auto-compact recommendation banner when Architect or any worker crosses 300k tokens                                                                                                 | Banner appears non-intrusively with one-click Compact trigger                                                 | Q-036        | S    |
| Q-042 | Verify 3-panel Sessions & Agents layout via fixture and hidden CDP screenshot (ORCA_BACKGROUND_LAUNCH=1)                                                                                | CDP screenshot shows 10 seeded workers + Architect + token meters with zero layout overlap                    | Q-020, Q-036 | S    |

## Phase 4 — Messaging Inbox UI (Postgres messages + MCP)

Shared mailbox UI over Postgres messages + MCP tools, replacing herdr agent prompt typing completely.

| ID    | Task                                                                                                               | Done when                                                                                                 | Depends on          | Size |
| ----- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------- | ---- |
| Q-043 | **[MVP]** Create Quibo Inbox panel reading Postgres messages table via pg-reader and MCP check_inbox               | Inbox lists messages addressed by stable agent name (architect, worker-*, omar) with timestamp and status | Q-012, Q-014, Q-022 | M    |
| Q-044 | **[MVP]** Build threaded conversation view grouped by ticket ID or agent pair with markdown rendering              | Clicking a thread shows ordered messages, sender role, and ack state                                      | Q-043               | M    |
| Q-045 | **[MVP]** Add compose and reply bar calling MCP send_message / reply (never herdr agent prompt)                    | Sending a message inserts into Postgres via MCP and appears in thread within 1s                           | Q-044               | S    |
| Q-046 | Wire real-time LISTEN/NOTIFY updates on Postgres messages table with 5s polling fallback when router switch is off | Incoming agent messages appear live without refresh and increment unread badge                            | Q-043               | M    |
| Q-047 | Add unread counter badge on sidebar icon and one-click Ack / Mark Read button calling MCP ack                      | Ack updates message state in Postgres and decrements badge immediately                                    | Q-043               | S    |
| Q-048 | Build 'Needs Omar' priority queue filter surfacing spec approvals, escalations, and blocked agents                 | Queue isolates human-action items at top of Inbox with clear reason tag                                   | Q-043               | S    |
| Q-049 | Add deep links from Inbox messages to the referenced Kanban ticket card and agent session pane                     | Clicking ticket ID or agent name opens its drawer/pane in one click                                       | Q-026, Q-035, Q-044 | S    |
| Q-050 | Show message delivery status (queued, notified, acked, replied) and router daemon health indicator                 | Users can see immediately if an agent has picked up a message or if router daemon is paused               | Q-016, Q-044        | S    |
| Q-051 | Write vitest unit tests for message thread grouping, stable-name validation, and MCP payload codecs                | All codec invariants pass and reject malformed agent addresses                                            | Q-044, Q-045        | S    |

## Phase 5 — Diff Review & Comment Loop to Agents

Factory Droid-style inline diff comments wired into Orca's existing diff-comments components and routed to factory agents.

| ID    | Task                                                                                                                                | Done when                                                                                                           | Depends on   | Size |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-052 | Inspect and hook into src/renderer/src/components/diff-comments/diff-comment-draft-submit.ts with a 'Send to Factory Agent' target  | Inline diff comment draft offers target selector (ticket's worker or architect) without breaking upstream Orca flow | Q-012, Q-035 | M    |
| Q-053 | Build structured diff-comment payload (file path, line range from diff-comment-line-range.ts, hunk snippet, ticket ID, instruction) | Payload serializes cleanly into MCP send_message body so receiving agent has exact file+lines context               | Q-052        | S    |
| Q-054 | Add review bundle mode: queue multiple inline diff comments and dispatch them as one atomic review message                          | Reviewer can draft 3+ line comments across files and click 'Send Review Bundle (3)' once                            | Q-053        | M    |
| Q-055 | Show agent reply and follow-up commit hash inline inside DiffCommentCard.tsx                                                        | When worker replies via MCP or pushes a fix commit, comment card updates to Resolved/Replied with link              | Q-046, Q-053 | M    |
| Q-056 | Surface PR CI checks and green-watch status in src/renderer/src/components/right-sidebar/checks-panel                               | Right sidebar displays CI check status, failing job log link, and last green-watch poll time                        | Q-016, Q-032 | S    |
| Q-057 | Auto-open ticket's git worktree diff in right panel when clicking a 'Review' card in Kanban                                         | One click on a Review ticket loads its worktree diff + PR checks in <1s                                             | Q-029, Q-056 | S    |
| Q-058 | **[Needs Omar]** Add 'Request Changes' (sends bundle to worker) and 'Approve & Merge' buttons (real-ticket merges gated on Omar)    | Request Changes dispatches to worker; Approve & Merge requires explicit Omar confirmation on real tickets           | Q-054, Q-056 | M    |
| Q-059 | Write vitest round-trip tests for diff-comment line-range serialization and review bundle formatting                                | Tests verify multi-file hunks, special characters, and line-remap edge cases                                        | Q-053, Q-054 | S    |
| Q-060 | Run CDP visual check of 3-panel diff review + inline comment card in light and dark modes                                           | Hidden-window CDP screenshot confirms clean spacing, legible diff lines, and readable comment popovers              | Q-055, Q-057 | S    |

## Phase 6 — Factory-Defined Panels (Haive bin/panel Contract)

Let any factory repo define its own UI panels via bin/panel <name> --meta|--rows|--data|--fetch|--run (Haive idea #2).

| ID    | Task                                                                                                                                                                                                                                | Done when                                                                                                              | Depends on   | Size |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-061 | Define bin/panel contract (--meta, --rows, --data, --fetch, --run, --session <cwd>, COST guard) in src/packages/quibo/src/panels/contract.ts (idea from `haive/docs/guide/build/panel-contract.md`, `haive-code-factory/bin/panel`) | Strict TS + runtime validator parses all 5 verbs, POLL/REFRESH/COST metadata, and workspace.json panels.meta overrides | Q-002        | S    |
| Q-062 | Build panel discovery runner resolving `<hub>/panels/` before engine panels + workspace.json overrides via @orca/process-host (idea from `haive-code-factory/bin/panel`)                                                            | Quibo lists all declared factory panels on hub load with hub overrides winning and zero hardcoded panel names          | Q-008, Q-061 | M    |
| Q-063 | Build generic declarative renderer for --meta + --rows inside right-sidebar/plugin-panels                                                                                                                                           | Any --rows panel renders sortable table rows, status tones, and search inside Orca's native panel chrome               | Q-003, Q-062 | M    |
| Q-064 | Extend generic panel renderer to support --data (key-value cards, counters, and grouped sections)                                                                                                                                   | Metrics and detail panels render cleanly without custom React code per panel                                           | Q-063        | S    |
| Q-065 | Wire --run row/panel actions with confirmation prompt, disabled-while-running state, and audit log                                                                                                                                  | Clicking an action executes bin/panel <name> --run <action> with safe argv (no shell interpolation) and refreshes rows | Q-063        | M    |
| Q-066 | Add cheap --data poll vs slow --fetch scheduler with BACKGROUND TTL, COST=claude quota guard, and max-2-concurrent cap (idea from `haive/docs/guide/build/panel-contract.md`, `haive/app/Sources/PanelRequest.swift`)               | Cheap --data reads cache on POLL; slow --fetch respects TTL, pauses near quota limits, and keeps RAM/CPU lean          | Q-062        | S    |
| Q-067 | Add panel error boundary and collapsible stdout/stderr inspector for debugging broken bin/panel scripts                                                                                                                             | A crashing or slow script shows exit code + stderr snippet without crashing Quibo                                      | Q-063        | S    |
| Q-068 | Ship two example reference panels in src/packages/quibo/examples/panels/ (factory-health, dbos-workflows)                                                                                                                           | Both reference panels run in fixture mode and serve as copyable templates for learning-heroes-ai                       | Q-064, Q-065 | S    |
| Q-069 | Write vitest security & parser tests for bin/panel argv escaping, path-traversal prevention, and malformed JSON                                                                                                                     | Tests block ../ panel names, shell metacharacters, and oversized (>2 MB) outputs                                       | Q-061, Q-065 | S    |

## Phase 7 — Persistent Terminals (Surviving App Restarts)

Extend Orca's existing src/main/daemon/ so agent terminals survive Quibo restarts (Haive idea #3) and keep memory lean.

| ID    | Task                                                                                                                                                                                                 | Done when                                                                                                                  | Depends on   | Size |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-070 | Audit Orca's src/main/daemon/ (daemon-entry.ts, terminal-host/, sessions/, history/) against Haive deskd persistence ideas (`haive/docs/2026-11-29-deskd-rust-design.md`, `haive/deskd/src/pane.rs`) | docs/quibo/DAEMON.md documents which server-side scrollback & reconnect behaviors Orca daemon already covers vs Quibo gaps | Q-003        | S    |
| Q-071 | Create Quibo session registry mapping stable agent/ticket names to Orca daemon PTY session IDs                                                                                                       | Registry persists to app userData JSON atomically and survives unclean Electron exit                                       | Q-070        | M    |
| Q-072 | Implement auto-reattach on Quibo startup with clean scrollback replay & handoff (idea from `haive/deskd/src/handoff.rs`, `server.rs`; using src/main/daemon/history/)                                | Quitting and relaunching Quibo restores live running agent PTYs with intact scrollback and no broken redraws in <2s        | Q-071        | M    |
| Q-073 | Add 'Keep terminals alive on quit' preference (default ON for factory sessions) + explicit 'Stop daemon & quit' menu item                                                                            | Normal Cmd+Q detaches cleanly; Stop daemon & quit terminates managed PTYs cleanly                                          | Q-072        | S    |
| Q-074 | Build herdr-to-daemon transition adapter so Quibo can view legacy herdr panes while spawning new workers in Orca daemon                                                                              | Both herdr panes and daemon PTYs appear seamlessly under the same factory host adapter                                     | Q-033, Q-071 | M    |
| Q-075 | Add daemon health & RSS memory widget in status bar (warn if daemon + PTYs exceed configurable RAM threshold for 16 GB Mac mini)                                                                     | Status bar displays live PTY count + total RSS MB and highlights high-memory shells                                        | Q-017, Q-071 | S    |
| Q-076 | Implement orphan PTY reaper suggesting cleanup for terminals whose ticket has been closed >24h                                                                                                       | Reaper lists stale PTYs and cleans them on confirmation (never kills active Architect pane)                                | Q-023, Q-071 | S    |
| Q-077 | Write vitest state-machine tests for daemon registry persistence, crash recovery, and duplicate attach handling                                                                                      | Tests verify atomic writes, corrupt-file recovery, and idempotent reattach                                                 | Q-071, Q-072 | S    |

## Phase 8 — Accounts, Usage, Costs & Keychain

Manage 3 Claude accounts + Cursor/Codex/Grok/local Qwen pool, track cost per account/ticket/day, and store secrets in Keychain.

| ID    | Task                                                                                                                                             | Done when                                                                                             | Depends on   | Size |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-078 | Extend Orca's src/main/claude-accounts/ and provider-accounts UI to show Omar's multi-account Claude pool and active worker bindings             | Pool view lists each Claude account, health, and which workers currently use it                       | Q-035        | M    |
| Q-079 | Add unified provider status rows for Cursor (src/main/cursor-accounts/), Codex (codex-accounts/), Grok (grok-accounts/), and local Qwen endpoint | Single Accounts panel shows availability and active model for all 5 providers                         | Q-078        | M    |
| Q-080 | Build per-account quota and rate-limit bar reusing src/main/claude-usage/ and src/main/usage/                                                    | Each account shows current window usage %, reset countdown, and rate-limit warning                    | Q-078        | S    |
| Q-081 | Build cost & token rollup table (by Account, by Ticket, and by Day) reading factory usage tables + Orca usage scanner                            | Table aggregates input/output/cached tokens and estimated USD/EUR cost with CSV export                | Q-014, Q-080 | M    |
| Q-082 | Implement account fallback policy config (e.g. Cursor quota hit -> next available Claude pool account, honoring LH_ALLOW_CLAUDE_WORKER)          | Policy exports JSON consumed by factory dispatcher and previews next fallback account in UI           | Q-079, Q-080 | M    |
| Q-083 | Wire Keychain secret store adapter reusing src/main/macos-keychain/ and src/main/linux-secret-service/ with .env fallback                        | Postgres DSN, API keys, and webhook secrets read from OS Keychain first, falling back cleanly to .env | Q-008        | M    |
| Q-084 | Add daily and per-ticket token/cost budget alerts (soft warning banner + optional dispatcher pause recommendation)                               | Crossing configured threshold triggers alert in Inbox and status bar                                  | Q-081        | S    |
| Q-085 | Add quick Account Pool Switcher dropdown in top bar for launching ad-hoc sessions on a specific account                                          | New manual session inherits selected account profile cleanly                                          | Q-078        | S    |
| Q-086 | **[Needs Omar]** Link Omar's personal Claude (3 accounts), Cursor, and Grok credentials into macOS Keychain via Quibo Accounts UI                | All personal accounts authenticate locally with zero secrets written to repo files                    | Q-079, Q-083 | S    |

## Phase 9 — Notifications, Slack App & GitHub App Manifest

Desktop notifications for human-needed events, Slack bot code (disabled until token), and an unregistered GitHub App manifest.

| ID    | Task                                                                                                                                             | Done when                                                                                        | Depends on   | Size |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------ | ---- |
| Q-087 | Wire desktop notifications via Orca's notifications.show host API (src/main/notifications/) for Needs-Omar queue, CI failures, and budget alerts | Clicking OS notification focuses Quibo and opens the exact ticket or Inbox thread                | Q-048, Q-084 | S    |
| Q-088 | Add notification preferences panel (per-event toggles, quiet hours, sound on/off) persisted in plugin storage                                    | Quiet hours suppress non-critical alerts while keeping Needs-Omar badge active                   | Q-087        | S    |
| Q-089 | Build Slack adapter in src/packages/quibo/src/integrations/slack/ (feature-flagged OFF by default; no live Slack calls without token)            | Adapter parses Slack events and formats Block Kit status/approval cards; unit tests pass offline | Q-012, Q-048 | M    |
| Q-090 | Implement Slack thread <-> Quibo Inbox bridge (slash command /quibo status and thread replies -> MCP send_message)                               | Mocked Slack payloads route cleanly into Inbox threads and return formatted ticket summaries     | Q-089        | M    |
| Q-091 | Generate GitHub App manifest JSON (docs/quibo/github-app-manifest.json) with minimal PR/checks/issues scopes (not registered)                    | Manifest validates against GitHub App schema and documents exact permissions needed later        | Q-001        | S    |
| Q-092 | Build GitHub PR/CI status adapter in src/packages/quibo/src/integrations/github/ using local gh CLI by default (App token optional)              | Fetches PR review state, check runs, and mergeability with zero new GitHub account required      | Q-002        | S    |
| Q-093 | **[Needs Omar]** Supply Slack Bot token and channel IDs in Keychain and enable QUIBO_SLACK_ENABLED=1 (when ready)                                | Test message posts to Omar's chosen Slack channel and replies sync back to Inbox                 | Q-083, Q-090 | S    |
| Q-094 | **[Needs Omar]** Review and optionally register GitHub App manifest on GitHub (not required for MVP; gh CLI covers local use)                    | Omar decides whether to register App or stay on local gh CLI                                     | Q-091        | S    |

## Phase 10 — Remote Machines (Tailscale/SSH) & Session Sync

Run and monitor agents on Omar's Mac mini and remote Tailscale/SSH runners, replacing manual herdr cross-device sync.

| ID    | Task                                                                                                                                                                                 | Done when                                                                                                  | Depends on   | Size |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-095 | Integrate Orca's src/main/ssh/ (remote-host, remote-exec) and ssh-host-form to register Mac mini and remote runner profiles                                                          | Remote runners appear in Quibo hub/host selector and open SSH terminals cleanly                            | Q-015, Q-032 | M    |
| Q-096 | Add Tailscale peer discovery helper (parses tailscale status --json) to auto-suggest runner hostnames and online status                                                              | Host form lists reachable Tailscale peers with latency and OS without manual IP typing                     | Q-095        | S    |
| Q-097 | Build SSH port-forward tunnel manager (reusing src/main/ssh/port-forwarding/) for remote Postgres factory DB and MCP server                                                          | Quibo on a laptop connects securely to Mac mini's Postgres & MCP over SSH tunnel with auto-reconnect       | Q-014, Q-095 | M    |
| Q-098 | Build Remote Runner Health card (CPU, RAM vs 16 GB ceiling, disk free, active workers, daemon status)                                                                                | Card flags when a runner crosses 80% RAM or low disk space                                                 | Q-095        | S    |
| Q-099 | Add host selector when dispatching a new worker via `factory host start --host <runner>` (remote seat idea from `haive/deskd/src/remote.rs`, `haive-code-factory/bin/lib/remote.sh`) | Workers can be placed on local Mac mini or a chosen remote Tailscale runner                                | Q-015, Q-095 | M    |
| Q-100 | Implement cross-device session metadata sync via Postgres (active workspace, pinned sessions, unread acks, layout prefs)                                                             | Opening Quibo on another machine restores the same active ticket/session view without manual herdr sync    | Q-014, Q-071 | M    |
| Q-101 | Design read-only multiplayer / multi-owner state schema (owner_id, visibility, presence) for future 'industrial district' sharing                                                    | Schema doc + TS types support multiple owners viewing shared tickets without breaking single-owner default | Q-100        | S    |
| Q-102 | Add flaky-network resilience: queue outgoing MCP messages locally when SSH/Tailscale drops and flush on reconnect                                                                    | Simulated 30s network drop loses zero messages and shows clear 'Reconnecting...' indicator                 | Q-019, Q-097 | M    |
| Q-103 | **[Needs Omar]** Approve SSH keys and Tailscale ACL tags for any additional remote runner machines beyond the Mac mini                                                               | SSH key-based login succeeds non-interactively on each approved runner                                     | Q-095, Q-096 | S    |

## Phase 11 — Local Packaging & Unsigned Builds

Fast, repeatable local unsigned macOS arm64 & Linux x64 builds — zero Apple Developer account, zero signing/notarization, zero paid certs.

| ID    | Task                                                                                                                                                 | Done when                                                                                         | Depends on   | Size |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------ | ---- |
| Q-104 | Configure unsigned local macOS arm64 (Apple Silicon) and Linux x64 build targets in config/electron-builder.config.cjs (identity: null, sign: false) | pnpm run build:quibo:local outputs unsigned Quibo.app / .dmg or AppImage with zero signing errors | Q-004        | M    |
| Q-105 | Wire build step to compile src/packages/quibo and bundle resources/plugins/quibo-factory into the packaged app                                       | Packaged unsigned app boots with Quibo Kanban, Sessions, and Inbox plugins pre-loaded             | Q-003, Q-104 | S    |
| Q-106 | Disable upstream stablyai auto-update feed in src/main/updater/ so Quibo never overwrites itself with stock Orca                                     | Updater reports 'Local build (manual update)' by default and never fetches stablyai releases      | Q-004        | S    |
| Q-107 | Add scripts/build-local-mac.sh one-command rebuild & install script for Omar's Mac mini (plus xattr -cr quarantine note)                             | Single script builds unsigned Quibo.app and copies it to ~/Applications/Quibo.app cleanly         | Q-104, Q-105 | S    |
| Q-108 | Add 16 GB Mac mini RAM budget smoke script measuring Electron main + renderer + daemon RSS with 10 mock workers                                      | Script logs RSS breakdown and verifies total Quibo footprint stays well under 1.5 GB idle         | Q-075, Q-105 | S    |
| Q-109 | Document local install, upgrade, and rollback steps in docs/quibo/LOCAL-INSTALL.md (including unsigned macOS launch instructions)                    | A beginner can rebuild, install, and roll back Quibo on macOS arm64 or Linux in <5 minutes        | Q-107        | S    |

## Phase 12 — Tests, Docs, Upstream Sync Drill & Week-1 Release

Prove the whole app end-to-end with hidden CDP checks, verify clean upstream merge, document simply, and tag v0.1.0-local.

| ID    | Task                                                                                                                                | Done when                                                                                                        | Depends on                        | Size |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---- |
| Q-110 | Add golden E2E journey (tests/e2e/golden-journeys/quibo-factory-flow.spec.ts) running with ORCA_BACKGROUND_LAUNCH=1                 | E2E boots Quibo in fixture mode, loads Kanban, switches to Architect session, sends Inbox reply, and exits green | Q-026, Q-036, Q-045               | M    |
| Q-111 | Run full unit test & security suite across src/packages/quibo (parsers, codecs, CLI escaping, daemon state machine)                 | 100% of Quibo vitest suites pass with zero skipped or flaky tests                                                | Q-021, Q-051, Q-059, Q-069, Q-077 | S    |
| Q-112 | Execute upstream sync dry-run (git fetch upstream && git merge --no-commit upstream/main) and verify core-touch guard               | Merge succeeds cleanly or with <5 trivial lines in Orca core; core-guard report archived                         | Q-007, Q-009                      | S    |
| Q-113 | Rewrite root README.md for Quibo: 1-page overview, Mermaid architecture diagram, local quickstart, and MIT attribution to Stably AI | README is concise, all English, beginner-friendly, and links to docs/quibo/                                      | Q-011, Q-109                      | S    |
| Q-114 | Write docs/quibo/ARCHITECTURE.md with wide Mermaid diagrams (Orca face, Quibo bridge, Factory brain, Herdr adapter)                 | Covers every package boundary in plain English without jargon walls                                              | Q-015, Q-061                      | S    |
| Q-115 | Write docs/quibo/PANEL-CONTRACT.md documenting bin/panel and factory host <verb> with copyable examples                             | Any agent or developer can add a new factory panel in <15 minutes following the doc                              | Q-068                             | S    |
| Q-116 | Write docs/quibo/UPSTREAM-SYNC.md weekly playbook for pulling stablyai/orca updates safely                                          | Step-by-step commands, conflict rules, and rollback steps fit on one page                                        | Q-112                             | S    |
| Q-117 | Run complete preflight checks (pnpm check:changed, pnpm tc:node, pnpm tc:web, pnpm tc:cli, oxlint, oxfmt)                           | All typecheck, lint, format, and build checks pass with zero errors                                              | Q-110, Q-111                      | S    |
| Q-118 | **[Needs Omar]** Build local v0.1.0-local unsigned release artifact and present Week-1 demo summary to Omar                         | Omar reviews working local Quibo build, confirms MVP goals, and decides next milestone or final app name         | Q-107, Q-113, Q-117               | S    |

## Phase 13 — Wiring Shipped Components to Live Data

Mounts and connects the UI and engine pieces that merged as standalone components. One PR per ticket.

| ID    | Task                                                                       | Done when                                                                           | Depends on          | Size |
| ----- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------- | ---- |
| Q-322 | Ticket page tabs: Overview, Timeline, Trace                                | Ticket page shows three tabs; Trace renders the ticket's OpenTelemetry spans        | Q-321               | M    |
| Q-330 | Wire Q-317 OrgSwitcher to real org data and remove the old plugin org pill | Switcher lists real orgs, selection persists, the plugin org pill no longer renders | Q-317               | S    |
| Q-331 | Wire Q-318 Pipeline tab to live ticket and session data                    | Pipeline tab updates from the live store with no fixture data                       | Q-318               | M    |
| Q-332 | Wire Q-319 Notion sync into the renderer and Kanban                        | Synced Notion tickets appear on the Kanban board and refresh on sync                | Q-319               | M    |
| Q-333 | Mount Q-328 HostsTree in the live Workspaces sidebar                       | Workspaces sidebar shows hosts and their workspaces; folder workspaces still render | Q-328               | M    |
| Q-334 | Wire Q-324, Q-325 and Q-326 into the engine dispatcher and runtime         | A ticket moving to ready is routed, dispatched and run end to end in fixture mode   | Q-324, Q-325, Q-326 | L    |
| Q-335 | Mount Insights tab in Factory view wired to OTel parser                    | Factory view shows an Insights tab fed by the OpenTelemetry parser                  | —                   | M    |
| Q-336 | Show ticket detail as Overview, Timeline and Trace tabs                    | Ticket detail shows the three tabs with Trace rendering the ticket's spans          | Q-322               | S    |
| Q-337 | Wire LibraryPage to the library indexer with sample items                  | Library screen lists items returned by the library indexer                          | Q-327               | M    |
| Q-338 | Show OrgSwitcher with sample orgs and a default org fallback               | Switcher lists sample orgs and falls back to a default org when none is selected    | Q-317               | S    |
| Q-339 | Remote Notion board, per-step env test, real memberId                      | Notion board loads remotely, per-step environment test passes, memberId is real     | Q-332               | M    |

Merged PRs: Q-336 #318, Q-338 #319, Q-335 #320, Q-337 #321, Q-339 #322.

## Phase 14 — Quibo Self-Build Backlog

Quibo self-build tickets, managed natively in the Quibo engine. Titles come from the engine; Q-361 and Q-363 may still be in flight.

| ID    | Task                                                                                   | Done when      | Depends on | Size |
| ----- | -------------------------------------------------------------------------------------- | -------------- | ---------- | ---- |
| Q-340 | Fix local workspace-record-read-ratchet failure on live-hosts.ts                       | Merged on main | -          | -    |
| Q-341 | Sync QUIBO_BACKLOG.md with Phase 13 merges and Phase 14 self-build backlog             | Merged on main | -          | -    |
| Q-342 | Add fixture and headless render tests for the mounted Insights tab                     | Merged on main | -          | -    |
| Q-343 | Add fixture tests for LibraryPage with libraryFolders and OrgSwitcher with real orgs   | Merged on main | -          | -    |
| Q-344 | Engine CLI status/runs summary command for self-build visibility                       | Merged on main | -          | -    |
| Q-345 | Wire live local OTel JSONL trace and cost reader into InsightsPanel                    | Merged on main | -          | -    |
| Q-346 | Per-organisation workflows, skills and agents management UI wiring                     | Merged on main | -          | -    |
| Q-347 | Insights tab Issues sub-tab from ticket events and traces                              | Merged on main | -          | -    |
| Q-348 | Add Pipeline tab filter by status and ticket search box                                | Merged on main | -          | -    |
| Q-349 | Show active Herdr runner branch and worktree link on Factory ticket detail             | Merged on main | -          | -    |
| Q-350 | Add Engine connection status tooltip with URL and machine run-agents badge             | Merged on main | -          | -    |
| Q-351 | Add keyboard shortcut and quick filter for Done tickets on Factory Kanban              | Merged on main | -          | -    |
| Q-352 | Integration tests for offline dual-machine claim contention and expired lease takeBack | Merged on main | -          | -    |
| Q-353 | Recovery tests for half-finished runs and orphan sessions across engine restart        | Merged on main | -          | -    |
| Q-354 | Graceful SIGTERM shutdown and restart resilience for quibo-engine-service              | Merged on main | -          | -    |
| Q-355 | Wire live engine events and runs into ticket detail Timeline and Trace tabs            | Merged on main | -          | -    |
| Q-356 | Repeatable CDP smoke verification script for Quibo Factory UI                          | Merged on main | -          | -    |
| Q-357 | Give Quibo its own userData folder and app identity                                    | Merged on main | -          | -    |
| Q-358 | Fix blank Insights and Org Members tabs when connected to Quibo Engine                 | Merged on main | -          | -    |
| Q-359 | Fix Needs you tab 'No database configured' message and duplicate Engine status dots    | Merged on main | -          | -    |
| Q-360 | Fix clicking T-N ticket links in the Pipeline tab                                      | Merged on main | -          | -    |
| Q-361 | Show live orca-runner and Engine agents in Workers tab and HostsTree working count     | Merged on main | -          | -    |
| Q-362 | Fix More tab blank render and add Library navigation entry                             | Merged on main | -          | -    |
| Q-363 | Merge upstream stablyai/orca main into Quibo (excluding .github/workflows)             | Merged on main | -          | -    |

## Phase 15 — Open and Unverified Follow-ups

Filed in the Quibo engine from items left open or unverified in earlier phases.

| ID    | Task                                                                                                  | Done when      | Depends on | Size |
| ----- | ----------------------------------------------------------------------------------------------------- | -------------- | ---------- | ---- |
| Q-364 | Notion read-only mode toggle and onboarding polish on top of assigneeUserIds                          | Open in engine | -          | -    |
| Q-365 | Real-app check of horizontal Kanban (Q-279) via CDP smoke script                                      | Open in engine | -          | -    |
| Q-366 | Real-app check of remote hosts, folder workspaces and light theme (Q-278/Q-281/Q-283)                 | Open in engine | -          | -    |
| Q-367 | Offline lease handling: late offline runs and dropped claim-lost replay (Q-307)                       | Open in engine | -          | -    |
| Q-368 | Surface sync conflict flag in the app UI (Q-303/Q-304)                                                | Open in engine | -          | -    |
| Q-369 | Herdr runner: capture real run summary and cost (Q-313)                                               | Open in engine | -          | -    |
| Q-370 | Wire org-config loader, ticket type/size and vault key source into engine runtime (Q-324/Q-325/Q-326) | Open in engine | -          | -    |
| Q-371 | Test DB hygiene: drop leaked temp DBs and fix SIGINT leak (Q-308)                                     | Open in engine | -          | -    |
| Q-372 | Ticket detail 'CI and tests' real data and mail thread bodies (Q-314)                                 | Open in engine | -          | -    |
| Q-373 | Limit-reset time zone handling (Q-306)                                                                | Open in engine | -          | -    |

## Out of Scope for Now (Future Notes)

- **Mobile app / mobile view:** Deferred; Orca's `mobile/` workspace is left untouched for now.
- **Apple code signing, notarization & paid certificates:** Deferred; Quibo runs locally as unsigned macOS arm64 / Linux x64 builds.
- **Cloud-hosted sync & full multi-owner SaaS:** Only local/Postgres session sync and a read-only schema prep (Q-100, Q-101) are in Week 1.
