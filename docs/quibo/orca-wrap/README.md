# Orca wrap plan

This folder holds the plan for making Quibo the outer layer that wraps Orca. The goal is to keep Orca's own code as close to upstream as possible. Today `main` does change Orca files; [section 9 of ARCHITECTURE.md](./ARCHITECTURE.md#9-the-wrapper-boundary-on-main) has the current boundary, the known leftovers and the rules.

- **Quibo decides:** orgs, members, least-privilege RBAC, ticket flows (feature/bugfix/chore), signed human gates, Needs you, per-org budgets and usage limits, Notion sync, and the headless engine service (Postgres).
- **Orca executes (isolated per org via Orca profiles):** Orca Bots (`SOUL.md` + `MEMORY.md`), automations, worktrees, terminals, agent sessions, multi-account quota switching, webhooks, browser and AI Vault, through `orcad` and its RPC.

## Index

| File                                           | What it covers                                                                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| [ARCHITECTURE.md](./ARCHITECTURE.md)           | Final architecture diagrams, per-org profile scoping, Orca Bots wrapping, data ownership, adapter contract, least-privilege RBAC, upstream sync |
| [PLAN.md](./PLAN.md)                           | Phases 0–5 and proposed tasks Q-400..Q-417 (shrunk Phases 2–3 by reusing Orca Bots & quota auto-switch)                                         |
| [LH-TICKET-FLOWS.md](./LH-TICKET-FLOWS.md)     | How the Learning Heroes feature, bugfix and chore flows and their human gates map to Quibo workflow steps                                       |
| [CLOUD-RELAY-SPIKE.md](./CLOUD-RELAY-SPIKE.md) | Decision (2026-12-22): no Orca Cloud at all; corrected connector table & Tailscale-only rule                                                    |
| [SLACK-SOCKET-MODE.md](./SLACK-SOCKET-MODE.md) | Phase 2 design doc: `quibo-engine` Slack Socket Mode ingress with least-privilege RBAC                                                          |
| [INSTALL-ORCAD.md](./INSTALL-ORCAD.md)         | macOS orcad build (incl. mobile web bundle), Node 24.22.3 requirement, and launchd bootstrap runbook                                            |
| [UI.md](./UI.md)                               | Proposed UI screens (mockups)                                                                                                                   |
| [screens/](./screens/)                         | Proposal mockup PNGs                                                                                                                            |

## How to update

- Docs-only changes to the wrap plan go in this folder, in English, through a PR. Omar merges.
- The Quibo Page "Quibo sobre Orca" is a view of these files. When the plan changes, update these files first, then refresh the Page.
- Task IDs Q-400..Q-417 are placeholders. [PLAN.md](./PLAN.md) lists what is done and what is left.

## Phase status

| Phase | Name                                                               | Status                                    |
| ----- | ------------------------------------------------------------------ | ----------------------------------------- |
| 0     | Cleanup                                                            | Proposed                                  |
| 1     | orcad + thin adapter + least-privilege RBAC + cloud-relay spike    | In progress (spike done, adapter PR open) |
| 2     | Per-org profiles, usage limits, Notion trigger, browser & AI Vault | Proposed                                  |
| 3     | Quibo UI as Orca plugin + Needs-you Slack routing + E2E            | Proposed                                  |
| 4     | Multi-machine and mobile                                           | Proposed                                  |
| 5     | Goal-based agents (later)                                          | Proposed (after Phases 1–3)               |

- [`MACBOOK-RUNNER.md`](./MACBOOK-RUNNER.md) — Phase 4 feature-flagged MacBook remote runner design (Tailscale-only, default OFF).
