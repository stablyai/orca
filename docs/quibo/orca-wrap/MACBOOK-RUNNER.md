# Phase 4 groundwork: MacBook remote runner (behind feature flag)

> **Status: design + feature-flagged code (`QUIBO_MACBOOK_RUNNER=1`, default OFF).** No installs have been performed on the MacBook.

## Goals

- Allow `quibo-engine` on the Mac mini to optionally burst up to **2 workers** onto Omar's MacBook over **Tailscale only** (`.ts.net` or `100.64.0.0/10`).
- Keep **zero Orca Cloud** dependency and **zero public ports**.
- Stay cleanly disabled whenever the MacBook is offline or `QUIBO_MACBOOK_RUNNER` is not enabled.

## Architecture

```mermaid
flowchart LR
  ENG["quibo-engine (Mac mini)"] -->|Tailscale WS :17745| MB["orcad (MacBook · <= 2 workers)"]
  ENG -->|Loopback WS :17741/:17742| MINI["orcad (Mac mini · <= 5 workers)"]
```

## Code

- `src/packages/quibo-engine/src/machines/macbook-runner.ts`: parses `QUIBO_MACBOOK_RUNNER`, validates Tailscale-only hostnames/IPs, and caps MacBook workers at `<= 2`.
- `src/packages/quibo-engine/src/machines/macbook-runner.test.ts`: unit tests.
