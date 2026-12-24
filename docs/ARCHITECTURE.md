# Orca architecture

A map of the processes, what each one owns, and where new code goes. For setup, see [`development.md`](./development.md).

The one idea to keep in mind: the **runtime** (`OrcaRuntimeService` in [`src/main/runtime/orca-runtime.ts`](../src/main/runtime/orca-runtime.ts)) owns projects, workspaces, terminals and agents on one machine, and answers one RPC protocol. The desktop app hosts a runtime, and so does the headless server (`orcad`). Windows, the CLI, phones and other computers are clients of it.

## Processes

```mermaid
flowchart TB
  subgraph clients[Clients]
    renderer[Renderer<br/>React UI]
    preload[Preload<br/>window.api]
    cli[CLI<br/>orca]
    mobile[Mobile app<br/>React Native]
  end

  subgraph desktop[Desktop machine]
    main[Electron main<br/>windows + runtime]
    backend[Backend<br/>usage service]
    daemon[Terminal daemon]
    ptyhost[orca-terminal-host<br/>Rust PTY host]
    helpers[Other native helpers]
  end

  subgraph remote[Server, SSH host or WSL distro]
    orcad[orcad<br/>headless runtime]
    rdaemon[Terminal daemon<br/>+ PTY host]
  end

  relay[Orca Relay<br/>cloud/]
  guest[WSL guest scripts]

  renderer --- preload
  preload -- Electron IPC --> main
  preload -. MessagePort .-> backend
  main -- MessagePort --> backend
  cli -- Unix socket / named pipe --> main
  cli -- WebSocket --> orcad
  main -- Unix socket / named pipe --> daemon
  daemon -- Unix socket / named pipe --> ptyhost
  main -- stdio --> helpers
  main -- "WebSocket, direct or over an SSH / wsl.exe tunnel" --> orcad
  main -- wsl.exe stdio --> guest
  orcad --> rdaemon
  mobile -- WebSocket on the LAN --> main
  mobile -- WebSocket --> relay
  main -- outbound WebSocket --> relay
  orcad -- outbound WebSocket --> relay
```

| Process                        | Owns                                                                                                                                                                                                                                                     | Starts at                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron main                  | Windows, menus, updates and other OS integration. By default it also hosts the runtime.                                                                                                                                                                  | [`src/main/index.ts`](../src/main/index.ts)                                                                                                           |
| Backend                        | A supervised child process. By default it only computes usage statistics. An opt-in switch (`ORCA_DESKTOP_CORE_OWNER=backend`) moves the whole desktop runtime here; main then forwards to it and terminal traffic uses the MessagePort.                 | [`src/main/backend/backend-entry.ts`](../src/main/backend/backend-entry.ts), supervised by [`src/main/backend-desktop/`](../src/main/backend-desktop) |
| Terminal daemon                | Terminal sessions, scrollback and screen state. It is detached, so terminals survive an app restart. Read its [`AGENTS.md`](../src/main/daemon/AGENTS.md) before touching the socket path.                                                               | [`src/main/daemon/daemon-entry.ts`](../src/main/daemon/daemon-entry.ts)                                                                               |
| `orca-terminal-host`           | PTY handles and their child processes, nothing else. Where `node-pty` is bundled, it is the fallback.                                                                                                                                                    | [`native/orca-terminal-host/`](../native/orca-terminal-host/README.md)                                                                                |
| `orcad`                        | The same runtime without Electron. `orca serve` runs it by default, except in the packaged macOS app, which normally [stays on Electron](../src/cli/runtime/serve/startup/serve-orcad-launch.ts); Orca also installs it on SSH hosts and in WSL distros. | [`src/main/orcad/launcher.ts`](../src/main/orcad/launcher.ts), then [`main.ts`](../src/main/orcad/main.ts)                                            |
| Preload                        | The typed `window.api` bridge. No product logic.                                                                                                                                                                                                         | [`src/preload/index.ts`](../src/preload/index.ts)                                                                                                     |
| Renderer                       | The React UI and its store. The web client is the same UI with `window.api` [reimplemented over the runtime connection](../src/renderer/src/web/web-preload-api.ts).                                                                                     | [`src/renderer/src/main.tsx`](../src/renderer/src/main.tsx)                                                                                           |
| CLI                            | Parses arguments, calls the runtime, prints the result.                                                                                                                                                                                                  | [`src/cli/index.ts`](../src/cli/index.ts)                                                                                                             |
| Mobile                         | The iOS and Android app. It pairs with a runtime and connects directly or through the relay.                                                                                                                                                             | [`mobile/`](../mobile/README.md)                                                                                                                      |
| Relay and other cloud services | Pairs a phone's outbound socket with a host's and passes frames between them. `cloud/` also holds the push gateway and the wire contracts; it is its own pnpm workspace.                                                                                 | [`cloud/`](../cloud/README.md)                                                                                                                        |
| WSL guest scripts              | Small Node programs that run inside a distro, for example to forward agent hooks to Windows. The full in-distro server is `orcad`, not this.                                                                                                             | [`src/wsl-guest/`](../src/wsl-guest)                                                                                                                  |
| Native helpers                 | File watching (`orca-sidecar`), computer use, the Wayland clipboard and similar. Some are child processes, others are addons loaded into the app.                                                                                                        | [`native/`](../native)                                                                                                                                |

Slow work runs in further workers and child processes. [`main-build-entry-points.ts`](../config/build-plugins/main-build-entry-points.ts) lists every entry of the desktop main build.

Every subprocess should start through [`@orca/process-host`](../src/packages/process-host/README.md), which handles output limits, cancellation, Windows arguments and killing process trees.

## Where does X go?

| You are adding                                                   | Put it in                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Something the UI, CLI, phone or another computer can ask for     | An RPC method in [`src/main/runtime/rpc/methods/`](../src/main/runtime/rpc/methods), with its parameter schema in [`src/shared/rpc-contract/`](../src/shared/rpc-contract). Register it in [`rpc-method-registry.ts`](../src/main/runtime/rpc/methods/rpc-method-registry.ts) and in either the [eager list](../src/main/runtime/rpc/methods/eager-rpc-method-registry.ts) or a [lazy group](../src/main/runtime/rpc/methods/lazy-rpc-method-groups.ts). |
| Phone access to an RPC method                                    | A route in [`runtime-rpc-mobile-method-routing.ts`](../src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts). Methods without one are refused.                                                                                                                                                                                                                                                                                               |
| Behavior of projects, workspaces, terminals or agents            | [`src/main/runtime/`](../src/main/runtime). It also runs in `orcad`, so it must not import `electron`; CI checks this.                                                                                                                                                                                                                                                                                                                                   |
| Something only the desktop shell can do (dialogs, windows, dock) | A handler in [`src/main/ipc/`](../src/main/ipc) and a bridge in [`src/preload/api/`](../src/preload/api).                                                                                                                                                                                                                                                                                                                                                |
| A CLI command                                                    | A spec in [`src/cli/specs/`](../src/cli/specs), a handler in the matching `src/cli/` folder, and an entry in [`handler-group-manifest.ts`](../src/cli/dispatch/handler-group-manifest.ts).                                                                                                                                                                                                                                                               |
| UI                                                               | [`src/renderer/src/components/`](../src/renderer/src/components), following the [style guide](./STYLEGUIDE.md).                                                                                                                                                                                                                                                                                                                                          |
| UI state                                                         | [`src/renderer/src/store/`](../src/renderer/src/store); read its [`AGENTS.md`](../src/renderer/src/store/AGENTS.md) first.                                                                                                                                                                                                                                                                                                                               |
| A runtime call from the UI                                       | [`callRuntimeRpc`](../src/renderer/src/runtime/rpc/calls/runtime-rpc-call.ts), with the local or a remote runtime as its target.                                                                                                                                                                                                                                                                                                                         |
| Types and pure logic used by more than one process               | [`src/shared/`](../src/shared)                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Installing, updating or connecting to a remote server            | [`src/main/managed-server/`](../src/main/managed-server) for `orcad` itself, [`src/main/ssh/`](../src/main/ssh) for SSH, [`src/main/wsl/`](../src/main/wsl) for WSL                                                                                                                                                                                                                                                                                      |
| CPU-heavy or blocking work in the desktop app                    | A worker, with an entry in [`main-build-entry-points.ts`](../config/build-plugins/main-build-entry-points.ts)                                                                                                                                                                                                                                                                                                                                            |

## One feature, end to end

`orca terminal send --terminal <handle> --text "npm test" --enter`, sent to a shell on this computer:

1. **CLI.** [`handler-group-manifest.ts`](../src/cli/dispatch/handler-group-manifest.ts) maps `terminal send` to [`terminal-send.ts`](../src/cli/terminals/terminal-send.ts), which calls the RPC method `terminal.send`.
2. **Transport.** [`local-runtime-send.ts`](../src/cli/runtime/connection/local-runtime-send.ts) finds the running runtime from its metadata file, and [`transport.ts`](../src/cli/runtime/connection/transport.ts) writes the request to its Unix socket or named pipe.
3. **RPC server.** [`runtime-rpc-lifecycle.ts`](../src/main/runtime/rpc/server/runtime-rpc-lifecycle.ts) opened that socket. The [`RpcDispatcher`](../src/main/runtime/rpc/dispatcher.ts) checks the request and runs [`terminal-send-method.ts`](../src/main/runtime/rpc/methods/terminal/terminal-send-method.ts).
4. **Runtime.** `sendTerminal` runs [plugin hooks](../src/main/runtime/terminal/input/terminal-plugin-hooked-input.ts), [resolves the handle to a live PTY](../src/main/runtime/terminal/input/terminal-input-dispatch.ts) and passes the bytes to the [PTY controller](../src/main/ipc/pty/runtime/controller.ts). (A prompt for a running agent takes `sendTerminalAgentPrompt` instead.)
5. **Daemon client.** The PTY's provider, a [`DaemonPtyAdapter`](../src/main/daemon/providers/adapter/daemon-pty-adapter.ts), sends a `write` message from [`daemon-pty-session-input.ts`](../src/main/daemon/providers/adapter/daemon-pty-session-input.ts).
6. **Daemon.** [`daemon-request-router.ts`](../src/main/daemon/server/daemon-request-router.ts) hands it to the [`TerminalHost`](../src/main/daemon/terminal-host/terminal-host.ts), whose [session](../src/main/daemon/sessions/session.ts) writes to its [subprocess handle](../src/main/daemon/pty-subprocess/subprocess-handle.ts).
7. **PTY host.** [`rust-pty-handle.ts`](../src/main/pty/rust-pty-host/rust-pty-handle.ts) frames the bytes for `orca-terminal-host`, where [`pty_session.rs`](../native/orca-terminal-host/src/pty_session.rs) writes them to the PTY.

The output returns through the daemon's [stream batcher](../src/main/daemon/transport/stream/daemon-stream-data-batcher.ts) to [`bind-listeners.ts`](../src/main/ipc/pty/provider/bind-listeners.ts), which feeds the runtime ([`onPtyData`](../src/main/runtime/terminal/output/pty-output-ingestion.ts)) and then the window: [`payload.ts`](../src/main/ipc/pty/delivery/payload.ts) sends `pty:data`, the [preload bridge](../src/preload/api/terminal/pty-bridge-stream-and-serialization.ts) forwards it, and [`pty-dispatcher.ts`](../src/renderer/src/components/terminal-pane/pty-transport/delivery/pty-dispatcher.ts) hands it to the pane.

Other clients join the same path partway:

- Typing in a desktop pane sends `pty:write` to [`write.ts`](../src/main/ipc/pty/ipc/write.ts) and joins at step 5.
- A paired phone calls the same `terminal.send` over a WebSocket and joins at step 3.
- With a remote server selected, the CLI's request goes over a WebSocket to that `orcad`, which runs steps 3 to 7 on its own machine.
