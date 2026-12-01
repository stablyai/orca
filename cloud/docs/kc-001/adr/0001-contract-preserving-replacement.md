# ADR-0001: Replace only the missing services, behind the existing contract

Status: proposed, 2026-11-30. Deciders: Engineering Coordinator; owner approval required for the gate in ADR-0007.

## Context

Kairo's connector client, its wire contract (`cloud/packages/connector-contract`) and the upstream relay/push servers are public. The connector service, the identity service and the GitHub App backend are not: `cloud/README.md` says the hosted connector "is not in this repository", and no code in either repo mounts `/v1/connector/hello`. Orca's Kairo build also hard-disables the whole surface with `ORCA_HOSTED_CLOUD_CONFIGURED = false`.

## Decision

Implement the missing services to speak the published contract, and leave the Kairo client's protocol path unchanged. Specifically: identity (`/v1/desktop/auth/*`), connector (`/v1/connector/*`) and GitHub ingress (App webhooks + the shared `matchesTrigger`).

## Options considered

| Option | Rejected because |
|---|---|
| Self-host the upstream cloud | The parts we need are not public; running relay/push gets us no connector |
| New protocol + new client path | Discards 4.5k lines of shared contract, breaks the Add Apps UI and every existing bot automation, guarantees upstream drift |
| Use Orca's hosted service | Violates the objective |
| Composio as the backbone | Composio event ingress is itself an Orca cloud service (`composio-events-ingress.ts`) |

## Consequences

- Compatibility is a compile-time property: the service imports the contract package, so drift fails the build.
- Our effort concentrates on the three genuinely missing services, not on reimplementing the client.
- We inherit the contract's known gaps (no per-delivery signature; owner-authority runs on untrusted text) and must document them.
- If upstream changes the contract, we follow rather than fork.
