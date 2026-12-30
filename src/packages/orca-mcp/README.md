# `@orca/mcp` — Standalone MCP Server for Orca

A lightweight, standalone MCP server that bridges a PersonalAgent to a local or paired remote Orca runtime (Desktop or headless `orcad`), including registering and managing Orca's outbound agent-event webhooks.

## Cross-Machine Setup (Primary Scenario)

1. **On the Orca host**, mint a paired runtime access link with the explicit outbound-webhooks grant:

   ```sh
   orca pair --address <reachable-host-or-tailscale-ip> --grant-webhooks
   ```

   _(If your PersonalAgent webhook receiver runs on a private/LAN/Tailscale address, also start Orca with `ORCA_OUTBOUND_WEBHOOK_ALLOW_PRIVATE=1` or `ORCA_OUTBOUND_WEBHOOK_ALLOW_ORIGINS=https://...`.)_

2. **On the PersonalAgent machine** (no `orca` binary needed), pair once:

   ```sh
   echo 'orca://pair?code=...' | node dist/cli.mjs pair
   ```

   Credentials are stored with owner-only (`0600`) permissions in `~/.config/orca-mcp/connection.json`, and the one-time pairing ticket is automatically exchanged for a persistent per-device token. Revoking the device on the Orca host (`orca pair revoke <id>`) immediately cuts off RPC access and pauses any webhooks created by that device.

3. **Run the MCP server**:
   - **Stdio (default)**:
     ```sh
     node dist/cli.mjs
     ```
   - **Loopback Streamable HTTP (no inbound auth, bound to `127.0.0.1` only)**:
     ```sh
     node dist/cli.mjs --http --port 8788
     ```
   - **Local same-machine mode**:
     ```sh
     node dist/cli.mjs --local
     ```

## Build & Typecheck

```sh
pnpm --filter @orca/mcp build
pnpm --filter @orca/mcp typecheck
```
