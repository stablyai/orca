# Decision: Zero Orca Cloud (connector-cloud)

**Date:** 2026-12-22  
**Decision:** **Quibo will NOT use Orca Cloud (`connector-cloud`, operated by Stably) at all.**  
**Reason:** Orca is the base and Quibo is the outer wrapper, so every external ingress must go through `quibo-engine` under our own RBAC and infrastructure.

## Hard rules

1. **Orca stays signed out of Orca Cloud** on every profile (`lh-prod`, `qb-personal`). The adapter enforces a `no-orca-cloud` guard that refuses any profile signed in to Orca Cloud or with any cloud connector enabled.
2. **All external ingress goes through `quibo-engine`:**
   - **Slack:** Slack Socket Mode directly from `quibo-engine` on the Mac mini (outbound WebSocket, zero public ports, deny-by-default RBAC). See [SLACK-SOCKET-MODE.md](./SLACK-SOCKET-MODE.md).
   - **GitHub events & PR watching:** handled by `quibo-engine` via our own GitHub App / webhooks or `gh` polling (never Orca's cloud GitHub connector).
   - **Webhooks:** handled by `quibo-engine`'s own webhook endpoint over Tailscale (never Orca's cloud webhooks).
3. **Mobile off-Tailscale cloud relay stays out:** phone and MacBook connect directly over Tailscale to `quibo-engine` and `orcad`.

## Corrected connector table

*Correction from earlier draft (per `stablyai/orca` `docs/site/content/docs/bots/connectors.mdx`): Orca's webhooks ALSO route through Orca Cloud, not locally.*

| Connector / Subsystem | Routes through Orca Cloud? | Requires Orca sign-in? | Quibo policy |
|---|---|---|---|
| **Slack** | **Yes** | Yes | **Disabled in Orca.** Replaced by `quibo-engine` Slack Socket Mode. |
| **Discord** | **Yes** | Yes | **Disabled in Orca.** |
| **GitHub (PR watch / triggers)** | **Yes** | Yes | **Disabled in Orca.** Handled by `quibo-engine` (GitHub App / `gh`). |
| **Linear** | **Yes** | Yes | **Disabled in Orca.** (LH uses Notion.) |
| **Webhooks** | **Yes** | Yes | **Disabled in Orca.** Handled by `quibo-engine` over Tailscale. |
| **Mobile cloud relay (`orcad-relay.ts`)** | **Yes (off-Tailscale)** | Yes | **Disabled.** Mobile uses Tailscale direct. |
| **Telegram** | No (direct) | No | Allowed if needed (local connector). |
| **Feishu / Lark** | No (direct) | No | Allowed if needed (local connector). |
| **iMessage** | No (direct) | No | Allowed if needed (local connector). |
| **Google** | No (direct) | No | Allowed if needed (direct). |
| **`orcad` WebSocket RPC (Tailscale)** | No (local / Tailscale) | No | **Used** by `quibo-engine` adapter. |
| **Orca Bots (`SOUL.md`/`MEMORY.md`), local cron automations, worktrees, terminals, browser, AI Vault** | No (local) | No | **Used** per org profile (`lh-prod`, `qb-personal`). |

## Self-hostable components & Option C note

- In the Orca repo, `cloud/apps/relay` (plus `relay-edge`, `relay-ingress`, `relay-fence-broker`), `cloud/apps/push`, and `cloud/apps/connector-wake` are open source and self-hostable (Node/Hono + Postgres or Cloudflare Workers), while the hosted `connector-cloud` and auth (`login.onorca.dev`) services are private.
- We also evaluated **Option C** (pointing `ORCA_CLOUD_*` env vars at a local `quibo-engine` shim implementing `cloud/packages/connector-contract`); see [`SLACK-SOCKET-MODE.md`](./SLACK-SOCKET-MODE.md) for the full trade-off comparison. **Option A remains the chosen architecture.**
