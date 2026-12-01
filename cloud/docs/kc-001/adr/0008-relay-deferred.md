# ADR-0008: Relay is deferred; upstream relay stays reusable

Status: proposed, 2026-11-30.

## Context

The directive scopes relay to "only where necessary for the initial connector and automation workflow". The acceptance scenario does not involve a phone or a remote host: the bot runs on the host that received the event. Upstream `cloud/apps/relay` is public, dockerised, and needs an issuer + JWKS from the identity service — which we will have.

## Decision

Do not deploy relay in v1. Keep the identity service able to issue relay-audience tokens and expose JWKS, so that deploying upstream relay later is configuration, not development.

## Consequences

- Less to secure, deploy and back up in v1.
- Mobile "automatic" connection mode stays unavailable, as it is today under Kairo.
- If the owner later wants remote-host connectivity, the path is: run `cloud/apps/relay` with `ORCA_RELAY_JWKS_URL` pointing at our JWKS, add `relay.use` to capabilities, and mint relay tokens — all additive.
