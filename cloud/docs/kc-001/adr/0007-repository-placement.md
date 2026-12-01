# ADR-0007: The service lives in `cloud/apps/kairo-cloud` for v1

Status: proposed, 2026-11-30. **Owner decision requested** (architecture.md §15.1).

## Context

The owner favours minimal divergence from Orca upstream and has not approved creating a new repository. The connector contract we must import lives in `cloud/packages/connector-contract` inside the Kairo repo.

## Decision

Develop the service inside the Kairo repo at `cloud/apps/kairo-cloud`, importing the contract as a workspace dependency. Defer `Studio-Saelix/kairo-cloud` until either the service stabilises or a second consumer needs it.

## Consequences

- Contract drift becomes a compile error instead of a runtime surprise.
- One PR can change protocol and consumer together, which is how the contract evolved upstream.
- Upstream merge friction is limited to additions under `cloud/apps/kairo-cloud`; upstream owns `cloud/apps/*` per service and does not edit that path.
- The service must not import from `src/` (desktop code), so extracting it later is mechanical.
- Cost: the Kairo repo grows by the service's source and its Compose/ops files. If the owner prefers separation now, the only real penalty is publishing or vendoring the contract package first.
