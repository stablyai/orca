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
- Q-097: build on `src/main/ssh/port-forwarding/` and `SshTarget.portForwards`.
- Q-098: key the health card by SSH target id.
- Q-099: add a host selector (`ssh:<target-id>`) to `HostStartRequest` and the `orca` adapter.
