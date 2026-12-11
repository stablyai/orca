# KT Identity account backend

Orca can use KT Identity for desktop and user-authorized server accounts. The default remains Orca Cloud; select the KT backend explicitly:

```bash
ORCA_ACCOUNT_BACKEND=kt-identity pnpm start
```

This backend uses the KT device-session contract, not an Orca Cloud authorization-code response or a NewAPI key. The Identity deployment must allow `orca_desktop` and `orca_server` device client types.

## Configuration

| Variable                         | Default / purpose                                                                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `KT_IDENTITY_BASE_URL`           | `https://login.ktyun.cc`; loopback HTTP is allowed only for local development.                                                                |
| `ORCA_CLOUD_CLIENT_ID`           | `orca-desktop`.                                                                                                                               |
| `ORCA_CLOUD_SERVER_CLIENT_ID`    | `orca-server` for user-authorized remote hosts.                                                                                               |
| `ORCA_CLOUD_CAPABILITIES_URL`    | Defaults to the KT Orca cloud capabilities endpoint. If it is unavailable, sign-in still works but share and Relay capabilities are disabled. |
| `ORCA_CLOUD_RELAY_TOKEN_URL`     | Optional KT Relay credential endpoint.                                                                                                        |
| `ORCA_RELAY_URL`                 | Optional KT Relay Director origin. Both Relay values must be configured before `relay.use` can be enabled.                                    |
| `ORCA_CLOUD_CONNECTOR_TOKEN_URL` | Optional KT connector-token endpoint.                                                                                                         |
| `ORCA_PUSH_GATEWAY_URL`          | Optional KT push gateway. Without it, the background push service does not fall back to the Orca-hosted gateway.                              |

A packaged managed build ignores endpoint overrides. Local development may use a loopback Identity server, but production endpoints require HTTPS.

## Session behavior

- The desktop creates an `orca_desktop` challenge; a user-authorized server creates an `orca_server` challenge.
- Telegram confirmation shows the verification code and opens the official KT deep link. The host polls and exchanges the challenge for access and refresh tokens.
- `kt_account_id` is the cloud owner ID. The Orca cloud-profile binding is stable as `kt-identity:<kt_account_id>`.
- Workspaces come from `/identity/v1/account/me`; selecting a workspace preserves the existing Orca profile-link lifecycle.
- A new Orca profile receives a separate device session, so profiles cannot revoke or overwrite each other's access tokens.
- Sessions, their device IDs and their account backend are sealed with the existing OS keychain or host-key storage. Production cannot fall back to plaintext.
- Logout refreshes an expiring access token when possible, revokes the matching device session, and then unlinks the local profile.
- Switching backends never sends a saved token to the other backend. A mismatched saved session requires a fresh sign-in instead.

The KT backend does not send account bearer tokens to Orca Cloud, its Relay, or its push gateway by default. Organization membership administration belongs to KT Identity. Deleting a KT account is not delegated to Orca's account-deletion API.

## KT Orca cloud

Artifact, Skill and Bot sharing remain Orca product capabilities. A KT Orca cloud service implements their existing HTTP+JSON APIs and uses Identity introspection and `/authz/can`; NewAPI remains responsible only for model routing, quotas, metering and audit.

The capability endpoint returns the existing `{ cloud?, organizations?, capabilities }` response shape. The client masks `relay.use` unless both KT Relay endpoints are configured. It does not infer permissions from client-supplied capability flags.

## Local verification

```bash
pnpm test src/main/orca-profiles/kt-identity/kt-identity-sign-in.test.ts \
  src/main/orca-profiles/cloud-auth/profile-cloud-auth-config.test.ts --maxWorkers=2
pnpm check:changed --base=v1.4.288
```

The tests use a temporary local HTTP Identity server and isolated profile storage. They do not sign in to a real KT or Orca account.
