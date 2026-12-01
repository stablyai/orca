# ADR-0003: TypeScript, Node 24, Hono, PostgreSQL — no extra infrastructure

Status: proposed, 2026-11-30.

## Context

The service must share types with `@orca-cloud/connector-contract` (TypeScript + zod), run on ARM64 without native build risk, and stay within a single small VM.

## Decision

- TypeScript on Node 24 (same major as `cloud/`; `engines` `>=24 <27`).
- Hono + `@hono/node-server` (already used by `cloud/apps/relay` and `cloud/apps/push`).
- PostgreSQL 17 via `pg`, plain SQL, numbered migrations.
- `jose` for JWT/JWKS, `crypto.scrypt` for passwords, `fetch` for GitHub.
- vitest for tests, reusing the contract's fixtures.

## Why not the alternatives

- **Redis/Kafka/RabbitMQ**: the queue needs per-conversation FIFO, a 30 s lease, and idempotent handoff. Postgres `SELECT … FOR UPDATE SKIP LOCKED` plus `LISTEN/NOTIFY` does this in one system with one backup and one failure mode. Adding a broker adds a second state store that can disagree with the first.
- **An ORM**: the schema is ~12 tables; hand-written SQL is smaller, faster to review, and keeps lock semantics explicit.
- **SQLite**: simpler for one host, but long polls plus webhook bursts plus backups on one file invite lock contention and make off-host backup a file-copy problem. Postgres also matches what relay/push already assume. (Owner note: PostgreSQL is a candidate, not a mandate; if Sencho already provides a managed instance, we use it.)
- **Go/Rust**: no contract reuse, and the domain is I/O-bound.
- **Bun**: `cloud/` pins Node and the relay/push images are Node; one runtime is cheaper than two.

## Consequences

- Node's single thread is enough for tens of requests per second; long polls are cheap (they wait on `NOTIFY`).
- Native dependencies are avoided deliberately, so the ARM64 image is a pure-JS build.
- Postgres is a hard dependency; the Compose file owns its version and its backup.
