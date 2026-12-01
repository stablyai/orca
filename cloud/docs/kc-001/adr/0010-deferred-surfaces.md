# ADR-0010: Deferred surfaces answer fail-soft, never hang

Status: proposed, 2026-11-30.

## Context

The contract covers far more than a GitHub slice: Slack, Linear, shares between accounts, access requests, bot pages, wake sockets, actions (reply/react/post), events and replies. The client calls several of these opportunistically. An unimplemented route that returns 500 can wedge the connector, because the client's retry policy treats most failures as transient.

## Decision

Every contract route exists in v1 and answers deliberately:

- Implemented: hello, poll, acks, events (persist only), replies (persist only), GitHub state/connect/redeem/link/default-bot/users.
- Known-unsupported: Slack, Linear, shares, access requests, links, bot pages, actions we do not serve, wake → a contract-shaped refusal (`{error:'unsupported'}` or the documented 404/204), never a 500 and never a hang.
- The hello answer advertises only features we implement, so a newer client does not send data we would silently drop.

## Consequences

- A bot connected to Slack or Linear degrades visibly instead of breaking the connector for GitHub too.
- We can add a surface without changing the client, because the route already exists and currently refuses.
- Tests must assert the refusal shapes, otherwise a refactor can turn a soft refusal into a 500.
