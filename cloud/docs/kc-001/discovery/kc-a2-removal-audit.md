# KC-A2 — Kairo cloud removal audit (read-only)

**Refs compared.** Worktree `HEAD` = `d29087eba22` (main as of PR #14). `origin/main` = `c37a1fb0ccc` (adds PR #15; `git diff --name-only HEAD origin/main` touches no cloud/connector/auth path, only `src/main/ssh/legacy-relay/*`, skills docs and CLI identity). `upstream/main` = `8e3b3eb6363` (stablyai/orca, 2026-11-30). Fork point = `git merge-base HEAD upstream/main` = `5126a8cd64b` ("fix(browser): stop clipping extension popup corners (#52231)", 2026-11-28). One `git fetch upstream --prune` ran before the coordinator's no-fetch notice; it completed and its upstream sha matches the coordinator's.

All paths are relative to the repo root. "Unverified" marks anything I did not trace end to end.

---

## 1. Change inventory

25 non-merge Kairo commits since the fork (`git log 5126a8cd64b..HEAD --no-merges`). Six of them touch cloud paths:

| Commit (PR) | Cloud-relevant paths | Effect |
|---|---|---|
| `772f345aeb0` (PR #1, merge `fea0b38dcc8`, 2026-11-29) "establish independent application foundation" | 117 files, +1579/−2351. New policy files `src/shared/orca-cloud-policy.ts`, `src/shared/application-external-services-policy.ts`, `src/shared/observability/application-observability-policy.ts`. Gates added in `profile-cloud-auth-config.ts`, `relay-host-install.ts`, `push-gateway-origin.ts`, `artifact-cloud-{config,request,service}.ts`, `skill-cloud-{auth,request,direct-upload}.ts`, `initialize-team-capabilities.ts`, `telemetry/client.ts`, `ipc/telemetry.ts`, `observability/*`, `ipc/feedback/*`, `updater-service.ts`, `nudge-campaign.ts`, `updater-changelog.ts`, plugin stats/telemetry. **Deleted:** `cloud-console-link.ts`, `shared/orca-cloud-console.ts`, `OrcaAccountSettingsPane.tsx`, `OrcaConsoleRow.tsx`, `ServerOrcaAccountPane.tsx`, `orca-account-settings-search.ts`, `AppRailAccountMenu*.tsx`, `OrcaProfileSignOutConfirmDialog.tsx`, plus 66–79 i18n keys per locale. IPC `orcaProfiles:openCloudConsole` and preload `openCloudConsole` removed. `electron.vite.config.ts` hard-codes `ORCA_POSTHOG_WRITE_KEY_LITERAL = 'null'` and `ORCA_DIAGNOSTICS_TOKEN_URL_LITERAL = 'null'` | **Gated** (compile-time false) for auth, relay, push, artifacts, skills, telemetry, diagnostics, feedback, promo, plugin stats. **Deleted** for account settings, console, account menu. **Build-time keys stripped.** |
| `81292ec5507` (PR #7) "establish visible product identity" | 126 files on cloud paths, mostly user-visible copy ("Orca" → "Kairo") e.g. `profile-cloud-callback-page.ts`, `connector-snapshot.ts`. Deleted `src/main/github/client/fetch/orca-star.ts` (+test) | Rebrand only, no behaviour change on cloud paths, apart from removing the star nag |
| `abf4f1ebf3f` (PR #5) | 2 connector-cloud files | Identity/branding strings |
| `592499a8d03` (PR #10) | `config/electron-builder.config.cjs`, `src/shared/app-lifecycle/identity/product-identity.json` | appId `com.stablyai.orca` → `io.saelix.kairo`; URL scheme `kairo`; `publish` disabled (`electron-builder.config.cjs:416-417` comment) |
| `85e9787a6f8` (PR #11) | 3 files (connector tests, CI) | No runtime effect |
| `f07006a2a2e` "describe manual Linux package upgrades" | Adds `src/shared/updater/application-updates-capability.ts` (`APPLICATION_UPDATES_CONFIGURED = false`), consumed in `GeneralUpdateSettingsSection.tsx` | Updater UI **gated**; manual-upgrade copy instead |

No commit redirects an endpoint. Every Orca host constant is still present; the cut is done with compile-time booleans.

## 2. Removed vs preserved

| Area | Present on `main`? | Reachable? | What happens today |
|---|---|---|---|
| `src/main/connector-cloud/**` (≈60 files) | Yes. **Functionally untouched**: the 9 files changed since fork are branding/test strings (`git diff --stat 5126a8cd64b..HEAD -- src/main/connector-cloud` = +12/−12) | No. `createConnectorCloud` returns `null` when `getOrcaCloudAuthConfig()` is unconfigured (`connector-cloud-install.ts:59-62`) | `runtime.setConnectorCloud(null)` (`connector-host-install.ts:93`). Webhooks, Composio upkeep and the team-policy listener are skipped (`:104-131`). RPCs throw `connectors_disabled` (`runtime/rpc/methods/connectors/connector.ts:34`, `connector-slack-mirror.ts:18`, `connector-cloud-install.ts:77`) |
| `src/main/relay/**` | **Does not exist** (`ls`: no such directory). The mobile relay client is `src/main/runtime/mobile-cloud-relay/**` | No. `installRelayHost` returns a no-op object (`relay-host-install.ts:39-47`) | Silent no-op |
| `src/main/runtime/push/**` | Yes, unchanged except the gate | No. `resolvePushGatewayOrigin` returns `null` (`push-gateway-origin.ts:5-7`); `orcad-desktop-push.ts:13-16` and `main-process-push-startup.ts:13` return early | Silent no-op |
| `src/main/artifacts/artifact-cloud-service.ts` | Yes | Partly. IPC is live and returns `{status:'unconfigured', message:'Orca Cloud is not available in Kairo.'}` (`:228-229`) | `artifact-cloud-request.ts:45-46` **rejects** with the same message |
| `src/main/skills/cloud/**` | Yes | Partly | `skill-cloud-auth.ts:22-23` returns `unconfigured`; `skill-cloud-request.ts:20-21` and `skill-cloud-direct-upload.ts:57-58` **throw** `Orca Cloud is not available in Kairo.` |
| Account/sign-in (`src/main/orca-profiles/**`) | Main side present: PKCE, loopback callback, session sealing, refresh, org members, server sign-in. `cloud-console/` **deleted** | Sign-in IPC is reachable. `connectCurrentOrcaProfile` returns `status:'unconfigured'` (`profile-cloud-service.ts:76-81`), and so do the other 3 service entry points (`:163,216,280`) and the org-member calls (`profile-cloud-org-members-service.ts:118-204`) | Renderer toast "Orca Cloud sign-in is not configured" (`orca-profiles-auth-actions.ts:101-110`) |
| Account UI | **Deleted:** settings pane `orca-account`, console row, server account pane, app-rail account menu, sign-out dialog. Kept: `OrcaSignInProgress.tsx` (`OrcaSignInButton`), used by Artifacts, Mobile and Bots | Kept buttons are reachable only where `configured` is checked (see §3) | — |
| Updater (`src/main/updater/**`) | Yes, whole electron-updater stack | No. Every `updater-service.ts` export short-circuits on `APPLICATION_UPDATES_CONFIGURED` (`:43-178`) | Settings show manual Linux upgrade copy (`GeneralUpdateSettingsSection.tsx:227-232`); auto/delay settings hidden (`:360-361`) |
| Telemetry (`src/main/telemetry/**`) | Yes (posthog-node client) | No. `client.ts:67, 265, 303, 319`; IPC `ipc/telemetry.ts:128,150,162`; write key compiled to `null` | First-launch consent surface hidden (`TelemetryFirstLaunchSurface.tsx:17`) |
| Diagnostics upload (`src/main/observability/**`) | Yes | Local collection yes; upload no | `uploadDiagnosticBundle`/`deleteDiagnosticBundle` **throw** "diagnostic upload endpoint is not configured for this build" (`observability/index.ts:232-241`); `resolveDiagnosticTokenEndpoint` returns `null` (`diagnostic-upload-endpoint.ts:22-24`) |
| Crash reporting | Crashpad capture is local: `crashReporter.start({uploadToServer:false})` (`crash-reporting/capture/crashpad-capture.ts:47-49`) | Dialog reachable | Send disabled (`CrashReportDialogSurface.tsx:304`), notice at `:220-226`; `submitFeedback` returns an error for crash (`ipc/feedback/feedback.ts:186-192`) |
| Feedback | Yes | No | `feedback.ts:178-184` returns "Feedback submission is not configured for this build."; `feedback-request.ts:42` gate |
| Team capabilities | Yes | No | `initialize-team-capabilities.ts:11` early return |
| Web client account API | Yes | Always `configured:false, state:'unconfigured'` (`src/renderer/src/web/preload-api/app/web-orca-profiles-api.ts:12-13`) | — |

## 3. Gates

**Master switch:** `ORCA_HOSTED_CLOUD_CONFIGURED = false` (`src/shared/orca-cloud-policy.ts:6`). It is compile-time and its comment says to "never derive hosted availability from settings, saved credentials, or environment". Most cloud gates inherit it through `getOrcaCloudAuthConfig()` (`profile-cloud-auth-config.ts:47-49`).

### Hard gates (feature refused or hidden)

| Feature | Condition | Location | What the user sees |
|---|---|---|---|
| Orca sign-in (all entry points) | `!configState.configured` | `profile-cloud-service.ts:76-81` → `orca-profiles-auth-actions.ts:101-110` | Error toast "Orca Cloud sign-in is not configured", description "Orca Cloud is not available in Kairo." |
| Bots on Slack/Linear/GitHub, webhook triggers | `createConnectorCloud` → `null` | `connector-cloud-install.ts:59-62` | Bots notice `{kind:'unconfigured'}` when the bot has links (`BotConnectorsHostNotice.tsx:69-73`), rendered via `BotHostSignInBlocked` (`bot-host-sign-in-from-here.tsx:67-76`): "Kairo on {{host}} was built without Orca Cloud sign-in. Install Kairo's release build there to sign it in." (misleading: release builds are also gated) |
| Connector RPCs (`connector.reply`, Slack mirror, act) | no seam | `connectors/connector.ts:31-35` | CLI/agent error `connectors_disabled` |
| Webhook automations | webhooks set only when connector exists | `connector-host-install.ts:104-106` ("Only a host with Orca Cloud makes webhooks") | Webhooks not started. Rendered UI state not verified |
| Composio apps for bots | `installComposioUpkeep` only inside `if (connector)` | `connector-host-install.ts:108` | Not traced in UI (**unverified**) |
| Artifact publish | `status==='unconfigured'` | `artifact-publish-flow.ts:69-77` | Toast "Artifact sharing is unavailable" plus the message |
| Artifacts page | `authStatus.configured !== true` | `ArtifactsPageStates.tsx` (unconfigured branch) | "Orca account sign-in is not configured on this machine yet." (the button was removed in `772f345aeb0`) |
| Skill share/install from cloud | `unconfigured` / throw | `skill-cloud-auth.ts:22-23`, `SkillInstallDialog.tsx:102` | Unconfigured message |
| Mobile Relay ("automatic") mode | `relayUnavailable = relayBlocked \|\| (!signedIn && !configured)` | `MobilePairingConnectionOptions.tsx:64-67` | Relay option disabled; `MobileRelaySignInPanel` not rendered because `needsSignIn` requires `configured` |
| Crash upload | `!CRASH_REPORT_UPLOADS_CONFIGURED` | `CrashReportDialogSurface.tsx:220-226, 304` | "Sending crash reports is not configured for this build. You can still copy the report and recent logs locally." Send disabled |
| Feedback | `!APPLICATION_FEEDBACK_CONFIGURED` | `ipc/feedback/feedback.ts:178` | Error "Feedback submission is not configured for this build." |
| Diagnostics upload | `!REMOTE_DIAGNOSTICS_CONFIGURED` | `observability/index.ts:232-241` | Throws. Privacy pane shows local-only controls (`PrivacyDiagnosticBundleControls.tsx`, changed in `772f345aeb0`; exact copy not traced) |
| Auto-update | `!APPLICATION_UPDATES_CONFIGURED` | `updater-service.ts:56-178`; `GeneralUpdateSettingsSection.tsx:107-361` | Manual upgrade description |

### Soft degradations (silent no-op, nothing shown)

Push gateway (`push-gateway-origin.ts:5`), relay host (`relay-host-install.ts:39`), team capabilities (`initialize-team-capabilities.ts:11`), telemetry (`telemetry/client.ts:67`), nudges and changelog (`nudge-campaign.ts:12`, `updater-changelog.ts:33`), plugin install stats and reporting (`plugin-install-stats-service.ts:54,162`, `plugin-install-telemetry.ts:41`), agent-CLI remote requirements (`agent-cli-model-requirements.ts:53`), server account line hidden (`BotSettingsGroups.tsx:243`).

## 4. Hardcoded endpoints and identities

| Item | Value | Read at | Configurable today? |
|---|---|---|---|
| Auth API base | `https://login.onorca.dev` | `profile-cloud-auth-config.ts:29` | `ORCA_CLOUD_API_URL` (`:54`), honoured in packaged builds too (HTTPS only), but unreachable behind the compile-time master flag |
| OAuth client id / scope | `orca-desktop` / `openid profile email offline_access` | `:30`, `:28` | `ORCA_CLOUD_CLIENT_ID`, `ORCA_CLOUD_AUTH_SCOPE` |
| Auth endpoints `/v1/desktop/auth/{authorize,session,refresh,capabilities,profile,org,logout,relay-token,connector-token}` | derived | `:74-99` | `ORCA_CLOUD_{AUTH,AUTHORIZE,SESSION,REFRESH,CAPABILITIES,PROFILE,ORG,LOGOUT,RELAY_TOKEN,CONNECTOR_TOKEN}_URL` |
| Server sign-in link | `https://login.onorca.dev/` | `src/shared/orca-account-server-sign-in.ts:65` | Constant |
| Relay director | `https://relay.onorca.dev` | `profile-cloud-auth-config.ts:31` | `ORCA_RELAY_URL` (`:101`); `ORCA_RELAY_REGION_OVERRIDE` (`relay-region-preference.ts:252`) |
| Connector | `https://connector.orca.dev` | `connector-origin.ts:5` | `ORCA_CONNECTOR_URL` (`:8`) |
| Push gateway | `https://push.onorca.dev` | `push-gateway-origin.ts:8` | `ORCA_PUSH_GATEWAY_URL`; `ORCA_MOBILE_PUSH_MODE` (`mobile-push-delivery-policy.ts:4`) |
| Artifacts/skills API | `https://share.onorca.dev` | `artifact-cloud-config.ts:4` | `ORCA_ARTIFACTS_API_URL` (`:19`), **but host allow-list forces `*.onorca.dev`, `*.orca.dev` or loopback** (`:22-30`). A compile-time block on any replacement host |
| Dev auth bypass | `ORCA_CLOUD_DEV_AUTH`, `ORCA_CLOUD_DEV_{USER_ID,EMAIL,DISPLAY_NAME}`, `ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION`, `ORCA_CLOUD_AUTH_TOKEN` | `profile-cloud-auth-config.ts:122,134`; `profile-cloud-dev-auth.ts:60-62`; `skill-cloud-auth.ts:44` | Unpackaged only, and also behind the master flag |
| Share links | `https://app.orca.dev/{bots,skills}/share/` | `BotShareReceiveFlow.tsx:66`, `SkillsPage.tsx:170`, `SkillInstallReviewContent.tsx:47` | Constant |
| Feedback | `https://orca.dev/v1/feedback` | `ipc/feedback/feedback-request.ts:10` | Constant (gated) |
| Diagnostics token URL | build literal `null`; env `ORCA_DIAGNOSTICS_TOKEN_URL` | `electron.vite.config.ts` (772f345aeb0), `diagnostic-upload-endpoint.ts:30` | Gated before env is read |
| PostHog write key | build literal `null` (was `ORCA_POSTHOG_WRITE_KEY`) | `electron.vite.config.ts` | No |
| Updater feed | `github.com/stablyai/orca/releases/latest/download`, `releases.atom`, `releases/download` | `updater-setup.ts:207`, `updater-prerelease-feed.ts:18,82`, `updater-release-readiness.ts:6` | Constant (dormant) |
| Promo content | `orca.dev/whats-new/{changelog,nudge}.json`, `orca.dev/changelog` | `updater-changelog.ts:14,36`, `nudge-campaign.ts:16` | Constant (gated) |
| Plugin stats | `https://orca.dev/plugins/stats.json` | `plugin-install-stats-service.ts:11` | Gated (+ `ORCA_PLUGIN_INSTALL_STATS`) |
| **Plugin kill-list** | `https://orca.dev/plugins/kill-list.json` | `plugin-kill-list-service.ts:13`, used at `:159` | **Not gated.** Intentionally kept as a security feed (comment `:11-12`). Refresh call sites and their conditions **unverified** |
| Docs/marketing links | `orca.dev/docs/*`, `orca.dev/download/android`, `www.onorca.dev/privacy` | `feature-wall-tiles.ts`, `mobile-platform-copy.ts:8,18`, `google-console-setup.ts:17-18` | Constant |
| Host-key proof context | `orca-connector-host-proof/v1` | `connector-host-key.ts:24` | Wire constant |
| GitHub App | `github.com/apps/orca-ide/...` | Fixtures only (`connector-setup.fixture.tsx:101`); the live value appears to come from the connector service (**unverified**) | Server-supplied |
| Desktop identity | appId `io.saelix.kairo`, scheme `kairo` (`product-identity.json`); upstream `com.stablyai.orca` (`upstream/main:config/electron-builder.config.cjs:148`) | `electron-builder.config.cjs:84,134,277` | Build-time. `orca://` deep links are still accepted (`orca-deep-link-url.ts:16`) |

Every `ORCA_*` env var above keeps its Orca name. No `VITE_*` or `KAIRO_*` variables are read on these paths (grep of `env.(ORCA|VITE|KAIRO)_*` across the cloud dirs).

## 5. Divergence from upstream

Scope: connector-cloud, mobile-cloud-relay, push, orca-profiles, skills/cloud, artifacts, updater, telemetry, observability, crash-reporting, feedback/telemetry/diagnostics IPC, webhooks, the new policy files, shared/connectors, account/app-rail/bots/orca-profiles/artifacts/crash/privacy UI, preload profiles, `cloud/`, `electron.vite.config.ts`.

- `git diff upstream/main...HEAD -- <scope>`: **187 files, +1409/−1697: 16 added, 12 deleted, 159 modified.**
  - Added: 4 policy/capability modules, 3 new app-rail menu files, 9 boundary tests.
  - Deleted: console link (+ test), `orca-cloud-console.ts`, 4 account settings files, 4 account menu files, sign-out dialog.
  - Modified: about 126 are branding copy from `81292ec5507`; the rest are 1–20-line gate insertions from `772f345aeb0`.
- `cloud/` (relay, push, connector-wake, contracts): **0 Kairo changes**.
- Upstream drift on the same scope since the fork (`5126a8cd64b..upstream/main`): **69 commits, 204 files, +8023/−2215**. Includes 19 `src/main/connector-cloud` files, 6 `cloud/packages/connector-contract` files, 13 updater files and 139 renderer files. Kairo is 488 upstream commits behind overall.

## 6. Restorable surface

All "intact" clients still need `ORCA_HOSTED_CLOUD_CONFIGURED` flipped. It is a compile-time const, so turning it on means a code change.

| Capability | Client state | Server availability | Call sites a replacement would serve |
|---|---|---|---|
| Desktop auth (PKCE, loopback, refresh, org, capabilities, connector/relay token mint) | **Intact** behind the flag; endpoints are env-overridable | **No server in repo** (`grep` of `cloud/` for `desktop/auth/authorize` and `connector-token` finds nothing). Contract exists only as client code | `profile-cloud-service.ts:76,163,216,280`; `profile-cloud-capability-refresh.ts:37`; `profile-cloud-org-members-service.ts:118-202`; `orca-server-sign-in-run.ts:70`; `connector-token-mint.ts` (`desktopConnectorTokenMint`, used at `connector-cloud-install.ts:113`) |
| Connector (Slack/Linear/GitHub events, replies, webhooks, wake) | **Intact**, no functional diff | Wire contract in `cloud/packages/connector-contract`; wake worker in `cloud/apps/connector-wake` (needs the auth service's JWKS: `env.ts:5-10,37-39`). The connector service itself is **not in the repo** (`cloud/README.md`: "The hosted service is run by Orca and is not in this repository") | `ConnectorCloud` built at `connector-cloud-install.ts:108-189`; `connector-transport.ts`, `connector-poll-client.ts`, `connector-hello.ts`, `webhook-cloud-routes.ts` |
| Mobile relay | **Intact** behind the flag | Server is open source in `cloud/apps/relay` (+ edge, ingress, fence broker) with no Kairo changes; it needs the relay token from the auth service | `relay-host-install.ts:55-66` → `desktop-relay-service.ts` |
| Push | **Intact**; host-key auth, no account needed (`profile-cloud-auth-config.ts:108` comment) | `cloud/apps/push` is in the repo. It needs APNs/FCM credentials for the **mobile app's** bundle id (see §8) | `main-process-push-startup.ts:13`, `orcad-desktop-push.ts:13` |
| Artifacts + skill sharing | **Must be re-adapted**: host allow-list at `artifact-cloud-config.ts:22-30` rejects non-Orca hosts; share links hard-coded to `app.orca.dev` | Not in repo | `artifact-cloud-request.ts`, `artifact-cloud-service.ts:257`, `skill-cloud-request.ts:23-26`, `skill-cloud-direct-upload.ts` |
| Account settings UI and console | **Deleted**; restore from `772f345aeb0^` or upstream, or rebuild | n/a | Was the settings pane `orca-account` plus the app-rail account menu |
| Telemetry / diagnostics / feedback / crash upload | **Re-adapt**: build-time key literals forced `null`; endpoints are `orca.dev` constants | Not in repo | `electron.vite.config.ts`, `diagnostic-upload-endpoint.ts`, `feedback-request.ts:10` |
| Updater | **Re-adapt**: feed constants point at `stablyai/orca` releases; electron-builder `publish` disabled | GitHub Releases on a Kairo repo would fit the generic feed | `updater-setup.ts:207`, `updater-prerelease-feed.ts`, `updater-release-readiness.ts` |

## 7. Local fallbacks that need no cloud

| Capability | Evidence |
|---|---|
| Mobile pairing over LAN ("local-only") | `use-mobile-pairing-connection-mode.ts:29`; panel copy "LAN does not need an account" (`MobileRelaySignInPanel.tsx`) |
| Scheduled automations (local tick) | `src/main/automations/automation-due-runs.ts:1-8`. Event triggers from Slack, Linear, GitHub and webhooks come only through the connector (`connector-connection-need.ts:5-10`). Not run-tested here |
| Home-chat-only bots | `connector-connection-need.ts:5` ("home-chat-only bots hear nothing", i.e. need no connector) |
| MCP server management | `src/main/mcp-servers/**`, incl. `bot-host-mcp-access.ts` |
| Linear (direct API key or OAuth to `api.linear.app`) | `linear-token-store.ts:32-40`, `linear-login-refresh.ts:18` |
| Google (user-supplied OAuth client, direct googleapis) | `google-client-file.ts:15-68,81`; `google-*.ts` |
| GitHub (direct API / gh) | `src/main/github/**` |
| Crash capture and diagnostic bundles (local only) | `crashpad-capture.ts:47-49`; `observability/index.ts:100` |
| **Not local:** webhook receivers, Composio | Webhooks are routes in Orca Cloud (`webhook-cloud-routes.ts:1`) and start only with a connector (`connector-host-install.ts:104-131`). No local HTTP listener in `src/main/webhooks` or `src/main/automations` (grep for `createServer`/`listen(` returned nothing) |

## 8. Risks and open questions

1. **Misleading copy.** `bot-host-sign-in-from-here.tsx:67-76` tells users to install "Kairo's release build" to sign in, but release builds are gated too. The toast and settings strings still say "Orca Cloud".
2. **Remaining live outbound call to Orca:** the plugin kill-list at `orca.dev` (`plugin-kill-list-service.ts:13`), ungated by design. Is that acceptable under directive 15? Refresh conditions were not traced.
3. **Compile-time master flag.** Restoring any capability means a code change plus a policy decision. The env overrides keep `ORCA_*` names, and `artifact-cloud-config.ts:22-30` blocks non-Orca hosts outright.
4. **No auth or connector server in the repo.** A replacement has to reimplement `/v1/desktop/auth/*` (token formats, JWKS, host-key proofs per `connector-host-key.ts`) from client code alone. That shape is unverified against any spec.
5. **Contract drift.** Upstream changed 19 connector-cloud and 6 connector-contract files after the fork. Pick one contract version before building a server.
6. **Identity coupling.** OAuth client `orca-desktop`, the GitHub App (`orca-ide`, apparently server-supplied), and push delivery to Orca's mobile app (APNs/FCM keyed to Orca's bundle) are tied to Orca-owned identities. Kairo's appId change (`io.saelix.kairo`) does not cover the mobile app. Whether the mobile push and relay protocols accept a non-Orca gateway is **unverified**.
7. **Web client** account API is hard-wired to `unconfigured` (`web-orca-profiles-api.ts:12-13`), separately from the shared flag.
8. **Ref drift.** `origin/main` (`c37a1fb0ccc`) is ahead of the audited `HEAD` by PR #15, which touches no cloud paths. `gh pr list` also shows PR #16 (docs) merged, which is not in the coordinator's ref snapshot.
