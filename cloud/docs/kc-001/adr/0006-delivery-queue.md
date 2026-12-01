# ADR-0006: Delivery queue in PostgreSQL with per-conversation FIFO

Status: proposed, 2026-11-30.

## Context

The contract fixes the observable semantics the desktop relies on: a 30 s lease (`connector-limits.ts` `leaseMs`), `received` vs `done` acks, triggers that are `done`-only (so they must be re-sent if a host dies), `unsettled` only on the first poll after a hello, at most one unsettled delivery per conversation, and one run per `event.key`. Polls hold up to ~50 s and return at most 20 deliveries.

## Decision

One `deliveries` table encoding those semantics as constraints:

- unique `(account_id, machine_id, conversation_key, seq)` for FIFO;
- state machine `queued → received → done | expired` with `lease_until`;
- unique `(machine_id, dedupe_key)` for idempotency, where `dedupe_key` is derived from the source event id;
- handoff with `FOR UPDATE SKIP LOCKED`, wakeups with `LISTEN/NOTIFY`, plus a 1 s re-check inside the hold;
- `done` releases the conversation's next row in the same transaction.

## Consequences

- Duplicate GitHub deliveries cannot create duplicate runs at the queue, even before the client's own ledger.
- No at-least-once/at-most-once ambiguity: delivery is at-least-once per delivery id, exactly-once per `dedupe_key`, and the client filters the rest.
- A stuck conversation blocks only itself; the ack of `done` is the release valve.
- Pruning is a maintenance job, not a hot path.
