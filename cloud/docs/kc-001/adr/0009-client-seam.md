# ADR-0009: A Kairo cloud policy seam instead of flipping Orca's constant

Status: proposed, 2026-11-30.

## Context

`src/shared/orca-cloud-policy.ts` sets `ORCA_HOSTED_CLOUD_CONFIGURED = false` and its comment says to keep it compile-time false and never derive availability from settings, saved credentials or environment. That policy exists to stop Kairo from accidentally contacting **Orca's** services. Flipping it would also re-enable Orca telemetry, diagnostics, feedback, artifacts, skills and the updater in one stroke — which contradicts the objective.

At the same time, `getOrcaCloudAuthConfig()` is the single choke point every hosted feature passes through, and the connector client is otherwise untouched.

## Decision

Add a separate, explicit policy for **our** cloud:

- `src/shared/kairo-cloud-policy.ts` exports `KAIRO_CLOUD_CONFIGURED` (build-time) and resolves `KAIRO_CLOUD_API_URL` / `KAIRO_CLOUD_CONNECTOR_URL` (https only, honoured in packaged builds).
- `getOrcaCloudAuthConfig()` consults `KAIRO_CLOUD_CONFIGURED` and the Kairo endpoints.
- `ORCA_HOSTED_CLOUD_CONFIGURED` stays `false`, and keeps gating telemetry, diagnostics, feedback, artifact/skill sharing, plugin stats, nudges, crash upload and the updater.
- `resolveConnectorOrigin()` prefers the Kairo connector URL.

## Consequences

- "No Orca-operated service in the path" is preserved literally: the Orca policy is still false.
- Exactly one policy file plus two call sites change; the protocol path is untouched.
- Self-hosters can point a release build at their own instance without rebuilding, because the URL override is env-based and https-only.
- The two policies can drift; a boundary test asserts that enabling `KAIRO_CLOUD_CONFIGURED` never enables an Orca-only feature.
