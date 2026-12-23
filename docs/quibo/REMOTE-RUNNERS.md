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

## Watch a run on the Mac mini from the MacBook

1. On both machines, sign in to the same Tailscale network. On the mini, turn on **Remote Login** (System Settings > General > Sharing).
2. On the mini, keep Quibo running and have a `quibo-engine` command that has `attach` in `~/.local/bin`, `/usr/local/bin` or `/opt/homebrew/bin`. The alias in [ENGINE-SETUP](./ENGINE-SETUP.md) is not enough: Watch does not read your shell profile. A script does, with the full path of `node` if that is elsewhere:

   ```sh
   mkdir -p ~/.local/bin
   printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$(command -v node)" "$PWD/src/packages/quibo-engine/dist/cli/main.js" > ~/.local/bin/quibo-engine
   chmod +x ~/.local/bin/quibo-engine
   ```

3. On the MacBook, add the mini under **Settings > SSH Hosts** (the Add form lists Tailscale peers) and choose **Test**. SSH keys are your own setup.
4. Add the project (or folder) on that host, using the path the mini runs it from.
5. In the factory plugin settings, set the engine URL and token.
6. On a card run by the mini, press **Watch**.

A tab opens with a "Running on Mac mini" header over the run's screen. What you type goes to the agent, including Ctrl-C. Press Ctrl-], or close the tab, to stop watching; the agent keeps running. The view is a text copy of the screen refreshed several times a second, without colors.

If several agents run in that workspace, Watch lists their terminals and stops, so nothing is typed into the wrong one. In the same tab, run `quibo-engine attach --terminal <handle>` with the one you want. The same command works on the computer itself:

```sh
quibo-engine attach --worktree branch:my-branch   # the only agent there, or a list
quibo-engine attach --terminal term_1234          # exactly this one
```

`quibo terminal attach` takes the same two flags and also stops with a list when several agents run there. A Quibo from before this change opens the first one without asking.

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
- Dispatch placement is an API only: the `orca` adapter takes `host` (`local` or `ssh:<target-id>`) on `spawn` and `start`, and `hosts()` lists the choices. A runner needs a worktree on it (a seat); herdr refuses `ssh:` hosts. This repo has no `factory host start` command or new-worker screen, and the Workers panel shows herdr agents only.
- The CLI can list and remove SSH targets but not add them.
- Not verified: no SSH connection was made and the app was not launched. This page comes from reading
  the source.

## Follow-ups

- Q-096 (done): the Add SSH host form lists Tailscale peers with OS, status and SSH-port latency; picking one fills host and label.
- Q-098: the SSH status menu shows runner health (CPU load, RAM against a 16 GB ceiling, disk free, workers, daemon) keyed by SSH target id. It needs Orca's managed server on the host; plain relay SSH shows it as unavailable.
