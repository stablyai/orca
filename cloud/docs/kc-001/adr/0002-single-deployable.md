# ADR-0002: One deployable, three internal modules

Status: proposed, 2026-11-30.

## Context

The directive names three logical responsibilities (identity/trust, Connect, Relay) and explicitly says they are not a requirement to deploy three services. The workload is one small team's events; the target is a single ARM64 VM with Compose and Sencho-managed lifecycle.

## Decision

Ship `kairo-cloud` as one image with three module directories (`auth`, `connector`, `github`), one Postgres database, one migration set, one health surface. Relay stays separate (it is an upstream app) and is deferred.

## Consequences

- One thing to deploy, back up, monitor and upgrade; ~150 MB idle.
- Module boundaries are enforced by dependency direction inside the codebase, not by the network. A future split is a move of files plus a queue, not a rewrite.
- Blast radius is shared: a crash in webhook handling takes polls down with it. Mitigated by process supervision and by keeping handlers short (persist-and-ack, work in the same transaction).
- If the service ever needs independent scaling, `github` is the first candidate to split because it is the only CPU-bound, externally-triggered module.
