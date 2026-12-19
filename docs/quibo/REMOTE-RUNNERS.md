# Remote runners (Mac mini and others)

A runner is an ordinary Orca SSH host. Quibo adds no code for registration or terminals; see Orca's
[SSH guide](../site/content/docs/ssh.mdx) for authentication and advanced options.

## Register a runner

1. Open **Settings > SSH Hosts**.
2. Choose **Add SSH host** (for example `<user>@<runner-host>:22`), or **Import from SSH config**.
3. Choose **Test**, then save.

Turn off **Reconnect on launch** for machines that are often asleep.

## Use it

- The runner is offered in the host selectors (add project, new workspace) and the status bar's
  **Remote Hosts**.
- `orca host list --json` lists it with the selector `ssh:<target-id>`.
- To open a terminal there, create a workspace on that host, or run
  `orca worktree create --host ssh:<target-id>` with the usual repo arguments. The first connection
  installs Orca's managed server on the runner.

## Tunnel to the factory database and MCP server

Quibo on a laptop reaches the runner's Postgres and MCP server through saved SSH port forwards. The runner keeps both services on `127.0.0.1`, and the laptop end of a forward binds to `127.0.0.1` only.

1. Connect to the runner, then add two forwards in the Ports panel. They are saved on the SSH target (`SshTarget.portForwards`) and reopen on every connect.

   | Service  | Local port | Remote host and port |
   | -------- | ---------- | -------------------- |
   | Postgres | 5432       | `127.0.0.1:5432`     |
   | MCP      | 7733       | `127.0.0.1:7733`     |

2. Point the project's `workspace.local.json` at the local ends. The DSN and token stay secret references.

   ```json
   {
     "postgres": { "dsn": { "env": "FACTORY_DATABASE_URL" } },
     "mcp": {
       "transport": "http",
       "url": "http://127.0.0.1:7733/mcp",
       "token": { "env": "FACTORY_MCP_TOKEN" }
     }
   }
   ```

Use the same MCP port on both ends: the factory MCP server rejects a `Host` header that names another port. If the laptop already uses 5432, pick another local port and use it in the DSN.

Reconnect:

- A lost SSH connection is reconnected by Orca, which then reopens the saved forwards.
- A forward that drops while the connection stays up is retried after 30 s, doubling to 10 min.

## Gaps

- No runner profile: an SSH target has no role, capacity or tag fields.
- Factory dispatch cannot pick a machine. `HostStartRequest` has no host field, the hub config has no
  runner list, and the `orca` adapter never passes `--host`. The adapter kinds in
  `host-contract.ts` (herdr, orca, ...) are terminal multiplexers, not machines.
- The CLI can list and remove SSH targets but not add them.
- Not verified: no SSH connection was made and the app was not launched. This page comes from reading
  the source.

## Follow-ups

- Q-096 (done): the Add SSH host form lists Tailscale peers with OS, status and SSH-port latency; picking one fills host and label.
- Q-098: the SSH status menu shows runner health (CPU load, RAM against a 16 GB ceiling, disk free, workers, daemon) keyed by SSH target id. It needs Orca's managed server on the host; plain relay SSH shows it as unavailable.
- Q-099: add a host selector (`ssh:<target-id>`) to `HostStartRequest` and the `orca` adapter.
