# Orca architecture

A map of the processes, what each one owns, and where new code goes. For setup, see [`development.md`](./development.md); for words such as pane, leaf, handle and host, the [glossary](./GLOSSARY.md); for a check that failed, [the list of ratchets](../config/scripts/static-analysis/README.md).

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
| `orcad`                        | The same runtime without Electron. `orca serve` runs it by default, except in the packaged macOS app, which normally [stays on Electron](../src/cli/runtime/serve/startup/serve-orcad-launch.ts); Orca also installs it on SSH hosts and in WSL distros. | [`src/main/orcad/launcher.cjs`](../src/main/orcad/launcher.cjs), then [`main.ts`](../src/main/orcad/main.ts)                                          |
| Preload                        | The typed `window.api` bridge. No product logic.                                                                                                                                                                                                         | [`src/preload/index.ts`](../src/preload/index.ts)                                                                                                     |
| Renderer                       | The React UI and its store. The web client is the same UI with `window.api` [reimplemented over the runtime connection](../src/renderer/src/web/web-preload-api.ts).                                                                                     | [`src/renderer/src/main.tsx`](../src/renderer/src/main.tsx)                                                                                           |
| CLI                            | Parses arguments, calls the runtime, prints the result.                                                                                                                                                                                                  | [`src/cli/index.ts`](../src/cli/index.ts)                                                                                                             |
| Mobile                         | The iOS and Android app. It pairs with a runtime and connects directly or through the relay.                                                                                                                                                             | [`mobile/`](../mobile/README.md)                                                                                                                      |
| Relay and other cloud services | Pairs the outbound socket of a phone or another desktop with a host's and passes frames between them. `cloud/` also holds the push gateway and the wire contracts; it is its own pnpm workspace.                                                         | [`cloud/`](../cloud/README.md)                                                                                                                        |
| WSL guest scripts              | Small Node programs that run inside a distro, for example to forward agent hooks to Windows. The full in-distro server is `orcad`, not this.                                                                                                             | [`src/wsl-guest/`](../src/wsl-guest)                                                                                                                  |
| Native helpers                 | File watching (`orca-sidecar`), computer use, the Wayland clipboard and similar. Some are child processes, others are addons loaded into the app.                                                                                                        | [`native/`](../native)                                                                                                                                |

Slow work runs in further workers and child processes. [`main-build-entry-points.ts`](../config/build-plugins/main-build-entry-points.ts) lists every entry of the desktop main build.

Every subprocess should start through [`@orca/process-host`](../src/packages/process-host/README.md), which handles output limits, cancellation, Windows arguments and killing process trees.

## Where does X go?

| You are adding                                                   | Put it in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Something the UI, CLI, phone or another computer can ask for     | An RPC method. See [adding an RPC method](#adding-an-rpc-method).                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A field in the reply of an existing RPC method                   | The reply's type. Make the field optional, because older hosts do not send it. The `older-host-reply` check catches a required one only for replies joined in [`rpc-result-by-method.ts`](../src/shared/rpc-contract/rpc-result-by-method.ts).                                                                                                                                                                                                                                           |
| Phone access to an RPC method                                    | The method's [`callers.phone`](#phone-and-teammate-access-to-an-rpc-method). A method without it is refused.                                                                                                                                                                                                                                                                                                                                                                             |
| Behavior of projects, workspaces, terminals or agents            | [`src/main/runtime/`](../src/main/runtime). It also runs in `orcad`, so it must not import `electron`; CI checks this. `OrcaRuntimeService` is built from named [parts](../src/main/runtime/parts/runtime-part-list.ts), each owning one job and its state: put new behavior in the part whose state it needs, or in a collaborator that part holds. See [Inside the runtime](#inside-the-runtime).                                                                                      |
| Something only the desktop shell can do (dialogs, windows, dock) | A handler in [`src/main/ipc/`](../src/main/ipc) and a bridge in [`src/preload/api/`](../src/preload/api). See [adding an IPC channel](#adding-an-ipc-channel).                                                                                                                                                                                                                                                                                                                           |
| A CLI command                                                    | See [adding a CLI command](#adding-a-cli-command).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A setting                                                        | See [`src/shared/settings/`](../src/shared/settings/README.md).                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A phone screen                                                   | See [the map of `mobile/`](../mobile/README.md#map-of-the-code).                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A setting saved on the phone                                     | See [what the phone saves](../mobile/README.md#where-things-live).                                                                                                                                                                                                                                                                                                                                                                                                                       |
| UI                                                               | [`src/renderer/src/components/`](../src/renderer/src/components), following the [style guide](./STYLEGUIDE.md). Logic for one feature stays beside its component; logic shared across features goes in [`lib/`](../src/renderer/src/lib). Wiring for the whole window, such as IPC listeners and app shortcuts, goes in [`app-shell/`](../src/renderer/src/app-shell). Components may import `lib/`, not the reverse. Some older `lib/` files still import components; do not copy them. |
| UI state                                                         | [`src/renderer/src/store/`](../src/renderer/src/store); read its [`AGENTS.md`](../src/renderer/src/store/AGENTS.md) first.                                                                                                                                                                                                                                                                                                                                                               |
| A runtime call from the UI                                       | [`callRuntimeRpc`](../src/renderer/src/runtime/rpc/calls/runtime-rpc-call.ts), with the local or a remote runtime as its target.                                                                                                                                                                                                                                                                                                                                                         |
| Types and pure logic used by more than one process               | [`src/shared/`](../src/shared). Import it as `#shared/<path>`, not `../../../shared/<path>`, from `mobile/`, `tests/` and the rest of `src/` except `src/packages/`. JSON and images stay relative.                                                                                                                                                                                                                                                                                      |
| Installing, updating or connecting to a remote server            | [`src/main/managed-server/`](../src/main/managed-server) for `orcad` itself, [`src/main/ssh/`](../src/main/ssh) for SSH, [`src/main/wsl/`](../src/main/wsl) for WSL                                                                                                                                                                                                                                                                                                                      |
| How a terminal starts, its pane, saved history and output        | [`src/main/pty/`](../src/main/pty). Its IPC handlers stay in [`src/main/ipc/pty/`](../src/main/ipc/pty).                                                                                                                                                                                                                                                                                                                                                                                 |
| Chats with agents: their sessions, delivery and transcripts      | [`src/main/native-chat/`](../src/main/native-chat/README.md)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Bots: their runs, chats, automations, tools and sharing          | [`src/main/bots/`](../src/main/bots/README.md)                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Orca's browser and how agents drive it                           | [`src/main/browser/`](../src/main/browser/README.md)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Calls, streams and status with other Orca servers                | [`src/main/runtime/environments/`](../src/main/runtime/environments)                                                                                                                                                                                                                                                                                                                                                                                                                     |
| CPU-heavy or blocking work in the desktop app                    | A worker, with an entry in [`main-build-entry-points.ts`](../config/build-plugins/main-build-entry-points.ts)                                                                                                                                                                                                                                                                                                                                                                            |

### Naming a file

- `.ts` files: kebab-case, hooks included, like [`use-bounded-host-rows.ts`](../src/renderer/src/components/host-picker/use-bounded-host-rows.ts).
- `.tsx` files that export a component, on desktop and phone: PascalCase after that component, like [`HostCombobox.tsx`](../src/renderer/src/components/host-picker/HostCombobox.tsx). Its `.web.tsx`, `.test.ts` and `.styles.ts` files keep that name.
- Kebab-case components only in [`ui/`](../src/renderer/src/components/ui), or when every component file directly in that folder already is, as in [`discuss-item/`](../src/renderer/src/components/github-item-dialog/discuss-item).
- Not covered: Expo routes in [`mobile/app/`](../mobile/app), native modules in [`mobile/modules/`](../mobile/modules) and [`mobile/packages/`](../mobile/packages), and vendored code in [`src/packages/xterm/`](../src/packages/xterm).

This is for new files. Many older ones differ; do not rename a file only to fit this.

### Inside the runtime

`OrcaRuntimeService` holds no state of its own. It is the front door that RPC handlers, IPC and the CLI call, over about 50 named **parts**:

- [`runtime-part-list.ts`](../src/main/runtime/parts/runtime-part-list.ts) lists every part with its one job. Start here to find where something lives.
- Each part is two files: `<name>-contract.ts` says what it offers and which parts it needs, and `<name>-part.ts` is the class that owns the state.
- A contract's type is what other parts may call. Code outside the runtime uses the part itself, `runtime.parts.<part>`.
- [`runtime-parts.ts`](../src/main/runtime/parts/runtime-parts.ts) builds them in order. A part may use any part built before it. One built after it arrives through `later`, limited to the members it calls.
- The file, git, review, skill, repository, browser and automation commands reach the service another way: [`install-command-surfaces.ts`](../src/main/runtime/construction/install-command-surfaces.ts) installs them from their controllers. Linear's come from [`runtime-linear-command-surface.ts`](../src/main/runtime/integrations/linear/runtime-linear-command-surface.ts), which loads them on first use.
- [`runtime-subscriptions.ts`](../src/main/runtime/parts/runtime-subscriptions.ts) starts what listens for changes, once every part exists.
- The code that carries out a request to start, stop or release a worker is beside its RPC methods in [`rpc/methods/orchestration/worker/`](../src/main/runtime/rpc/methods/orchestration/worker). Automatic release, launch texts and the database are in [`orchestration/`](../src/main/runtime/orchestration). New logic belongs there too.

To let a part use another one:

1. Add it to the `Deps` type in the part's contract. Name one that is built later as `Late<Part, 'member'>`, with only the members you call.
2. Pass it where the part is built, in the `<stage>-parts.ts` file: the part itself, or `later.<part>`.
3. If no earlier part has called back into it before, take it off the `NeverLate` list in [`late.ts`](../src/main/runtime/parts/late.ts) and add it to `later` in `runtime-parts.ts`.

A part has no way to the whole runtime except `host.service`, kept for code that still takes the whole runtime; do not add uses. To look up something kept per runtime, pass `host.key`.

To add a part, write its two files, build it in the `<stage>-parts.ts` file where its dependencies exist, and add it to `runtime-part-list.ts`. Callers outside the runtime reach it as `runtime.parts.<part>`; a function that needs only one part takes that part, not the runtime.

A test that replaces a method must do it on the part (`runtime.parts.mail`), because the other parts call it there, not on the service.

### Adding an RPC method

1. If it takes parameters, add their schema to the domain's folder in [`src/shared/rpc-contract/`](../src/shared/rpc-contract). Otherwise its `params` are `null`.
2. Define it in its domain's folder in [`src/main/runtime/rpc/methods/`](../src/main/runtime/rpc/methods), such as `terminal/`, and add it to the list its siblings are in. `permission` says what a paired client must be granted to call it. `share` says whether a teammate who only has an agent's chats may; `...notShared('workspace')` sets both. A new domain gets a folder. Agent methods are split by area in `bots/`, such as `bots/items/`; `connectors/` holds what an agent does on Slack and the like, and `bots/connectors/` holds setting those up. A file in `bots/` drops the words its folder already says, unless only one word would be left. Some older files still sit loose, such as `bots.ts` and `webhooks.ts`; don't add to them.
3. If the handler calls a new Jira, emulator, browser or Linear command, add its name to that list: Jira and emulator in [`lazy-edge-command-bindings.ts`](../src/main/runtime/construction/lazy-edge-command-bindings.ts), browser in [`runtime-edge-command-controller.ts`](../src/main/runtime/construction/runtime-edge-command-controller.ts), Linear, with the group it belongs to, in [`runtime-linear-command-surface.ts`](../src/main/runtime/integrations/linear/runtime-linear-command-surface.ts). The Jira and emulator lists take only commands that return a promise; bind another one beside `jiraCancelGenerateIssueSummary` in the browser list's file.
4. Only if no list fits, add a new one to a [lazy group](../src/main/runtime/rpc/methods/lazy-rpc-method-groups.ts), or to the [eager list](../src/main/runtime/rpc/methods/eager-rpc-method-registry.ts) if startup needs it. A group finds its methods by name, so one outside its prefixes goes in `exactNames`; step 6 fails until it does. The method types, the params catalog and the tests read every method from these groups.
5. Say in the method's `callers` whether a phone may call it and what a workspace teammate may do with it, as [below](#phone-and-teammate-access-to-an-rpc-method). `pnpm tc:node` fails while it is missing.
6. Run `pnpm generate:rpc-params-catalog`, which gives clients the method's name and parameter types, gives admission its `callers`, and lists the streams. `pnpm tc:node` fails until a new method is in it; CI fails while any of it is out of date.

An older host answers `method_not_found`, or `forbidden` to phones and teammates, so decide what its clients show. The UI calls the method with [`callRuntimeRpc`](../src/renderer/src/runtime/rpc/calls/runtime-rpc-call.ts); list its reply in its domain's results type, joined in [`rpc-result-by-method.ts`](../src/shared/rpc-contract/rpc-result-by-method.ts) (join a new domain's there), to have callers' types checked against the handler.

#### Phone and teammate access to an RPC method

```ts
defineMethod({
  name: 'yourDomain.yourMethod',
  permission: 'workspace',
  share: 'not-shared',
  callers: {
    phone: 'execution-host',
    teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'hostList', member: false }
  },
```

[`rpc-method-callers.ts`](../src/main/runtime/rpc/callers/rpc-method-callers.ts) has every field, and [`runtime-rpc-mobile-method-routing.ts`](../src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts) the hosts `phone` can name; `phone` and `teammate` both take `'refused'`. `viewWindow` is for the few calls a window viewing a teammate's workspace makes about its own computer, or streams that stay silent there. The host reads them from the generated [`declared-rpc-callers.generated.ts`](../src/main/runtime/rpc/callers/declared-rpc-callers.generated.ts). A method missing from that file is refused to phones.

- `member` says whether a team Member, who may use an agent but not change it, may call it too. Set it on a new method a teammate can reach.
- A `browser` method a teammate can reach also needs a bucket in [`teammate-browser-methods.ts`](../src/main/bots/team-share/teammate-browser-methods.ts); without one it stays refused.
- A `bots`, `google` or `webhooks` method a teammate can reach is held to the shared agent. One that would change the owner's other agents takes `teammate: 'accountWide'`, which refuses it.

To check a change to who may call what, compare the output of `node config/scripts/plugin-authoring/rpc-catalog/print-rpc-caller-access.mjs` before and after. It leaves out team Members.

#### Moving an IPC copy onto its RPC method

Some features exist twice: as an RPC method for phones, the CLI and paired clients, and as an IPC channel plus a web client copy for the desktop window. To keep only the method (example: the shell checks in [`host-capabilities.ts`](../src/main/runtime/rpc/methods/host-management/host-capabilities.ts), read by [`windows-terminal-capability-read.ts`](../src/renderer/src/runtime/hosts/capabilities/windows-terminal-capability-read.ts)):

1. Compare both paths: who may call, how input is checked, which host or repo is picked, when the call returns, which events follow, and what the UI shows when the call fails. The web copy often turns a failure into an empty answer. If they differ, change the method first or keep both.
2. Call the method with `callRuntimeRpc` for every target, and give the caller the failure answer the old copy gave.
3. Time the first call in a built app. A method the window never called before can pull in every lazily loaded feature; if so, add its file to [`main-chunk-classification-rules.ts`](../config/build-plugins/main-chunk-classification-rules.ts).
4. Delete the handler and its entry in any channel list, the bridge and its type, and the web copy. The type checker then finds the callers left.

### Code for older versions

Hosts, desktops and phones update separately, so each accepts older ones: down to the minimums in [`protocol-version.ts`](../src/shared/remote-runtime/protocol/protocol-version.ts), which also says which release brought each protocol. New features do not raise the protocol. A host lists them as **capabilities**, and a client falls back on a host that lacks one.

- For the fallback of a capability there is nothing to record: `pnpm compat:removable` works out from the release tags which ones every accepted host already has.
- For a host that may lack an RPC method, check the failed call with `isMethodMissing(error, HOSTS_BEFORE.v1_4_206)` from [`hosts-before.ts`](../src/shared/older-versions/hosts-before.ts). Name the first stable tag that has the method (the next release, if none has it yet), and the newest one when a check serves several methods. If our own server can also refuse the call (a teammate's, or one it relays), it isn't about age: use `isRefusedByHost(error)`. `pnpm compat:removable` says which releases are due: delete one from the file, and the type checker lists every branch that can go. The [`method-missing`](../config/scripts/static-analysis/process-boundaries/check-method-missing-ratchet.mjs) check stops new hand-written checks.
- To look up several names at once, try `pnpm compat:find v1.4 src/main/runtime/rpc "name: 'accounts.list'" "name: 'bots.roster'"`. It finds the first exact text match in local stable tags for that series. Check the registration and any gaps in the tags before choosing a release.
- Everything else kept for older versions or older saved data gets a comment that says when it may go, such as `// COMPAT(<name>): older hosts do not send this; remove once hosts before v1.4.206 are refused.` or `revisit 2027-06-30`. The command can judge those two forms; it prints any other condition for you to judge. The [`compat-tag`](../config/scripts/static-analysis/process-boundaries/check-compat-tag-ratchet.mjs) check asks for it in a new file with `legacy` in its name.
- `pnpm compat:removable v1.4.200` answers what could go if no older host than that were accepted. `pnpm compat:list <name>` finds every place with that tag.

### Adding an IPC channel

**About a host? [`callRuntimeRpc`](../src/renderer/src/runtime/rpc/calls/runtime-rpc-call.ts). About this window or this OS? `window.api`.** A host is the computer a project lives on: this one, a server, an SSH host or a WSL distro.

| `window.api` groups                                                                                            | For new code                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Window and OS, such as `app`, `shell`, `notifications`, `appIcon`                                              | an IPC channel, with the steps below                                                                                                                                                                                                               |
| Both ways exist, such as `git`, `gh`, `gl`, `jira`, `linear`, `fs`, `repos`, `projects`, `worktrees`, `skills` | an [RPC method](#adding-an-rpc-method). The [`ipc-rpc-twin`](../config/scripts/static-analysis/process-boundaries/check-ipc-rpc-twin-ratchet.mjs) check refuses a new copy; [remove an old one](#moving-an-ipc-copy-onto-its-rpc-method) like this |
| A host's, but IPC only, such as `notebook`, `ephemeralVm`                                                      | an RPC method                                                                                                                                                                                                                                      |

1. Write the handler in its domain's folder in [`src/main/ipc/`](../src/main/ipc) and register it from [`register-core-handlers.ts`](../src/main/ipc/register-core-handlers/register-core-handlers.ts). That folder is for registering handlers; the work they do goes in its own folder under `src/main/`, and nothing there may start importing `ipc/`. Older imports remain, and start-up files that register handlers [are exempt](../config/scripts/static-analysis/README.md). A handler that loads on first use also needs its channel in its group's list, such as those in [`lazy-rare-ipc-handlers.ts`](../src/main/ipc/register-core-handlers/lazy-rare-ipc-handlers.ts).
2. In the domain's folder in [`src/preload/api/`](../src/preload/api), add the type to the `*-api.ts` file and the call to the `*-bridge.ts` file. A new namespace also joins [`api-types.ts`](../src/preload/api-types.ts) and [`index.ts`](../src/preload/index.ts).
3. Say what the web client does in [`web-preload-api.ts`](../src/renderer/src/web/web-preload-api.ts). A call missing there only logs a warning and returns a default.

### Adding a CLI command

1. Add the spec (path, flags, help) in [`src/cli/specs/`](../src/cli/specs). A new specs file also needs an entry in [`specs/index.ts`](../src/cli/specs/index.ts). List a flag that takes no value in the spec's `booleanFlags`, unless it is already in [`CLI_BOOLEAN_FLAGS`](../src/shared/cli/cli-argument-boundary.ts), which applies to every command. Give every new flag a help line in [`flag-help-text.ts`](../src/cli/discovery/flag-help-text.ts).
2. Write the handler in the domain's folder, such as [`src/cli/bots/`](../src/cli/bots).
3. Add the command's key to its handler group. Many domains keep their groups in their own file, such as [`bot-handler-groups.ts`](../src/cli/bots/bot-handler-groups.ts); the rest are listed in [`handler-group-manifest.ts`](../src/cli/dispatch/handler-group-manifest.ts), which joins them all. A test fails if a spec has no group.
4. If people should find it from `orca --help`, give the spec a `rootHelp` section; a whole family of commands gets one row in [`root-help.ts`](../src/cli/discovery/root-help.ts). `orca <command> --help` comes from the spec. A common command also gets a line in [`root-help-text-secondary.ts`](../src/cli/discovery/root-help-text-secondary.ts). A new first word goes in [`cli-command-names.ts`](../src/main/startup/cli-launch/cli-command-names.ts). Describe the command in the site's [`reference.mdx`](./site/content/docs/cli/reference.mdx).
5. If agents should use it, describe it in the matching guide in [`src/cli/skills/guides/`](../src/cli/skills/guides), then run `pnpm generate:bundled-skill-guides`. `orca-cli.md` has a size limit, so put rare jobs in [`orca-cli/references/`](../src/cli/skills/guides/orca-cli/references).

The `*-eval/` folders in `src/cli/` are not commands. They score how well real agents use the CLI (`pnpm eval:bot-automations`, `pnpm eval:bot-orchestration`) and are left out of the CLI build.

## One feature, end to end

`orca terminal send --terminal <handle> --text "npm test" --enter`, sent to a shell on this computer:

1. **CLI.** [`handler-group-manifest.ts`](../src/cli/dispatch/handler-group-manifest.ts) maps `terminal send` to [`terminal-send.ts`](../src/cli/terminals/terminal-send.ts), which calls the RPC method `terminal.send`.
2. **Transport.** [`local-runtime-send.ts`](../src/cli/runtime/connection/local-runtime-send.ts) finds the running runtime from its metadata file, and [`transport.ts`](../src/cli/runtime/connection/transport.ts) writes the request to its Unix socket or named pipe.
3. **RPC server.** [`runtime-rpc-lifecycle.ts`](../src/main/runtime/rpc/server/runtime-rpc-lifecycle.ts) opened that socket. The [`RpcDispatcher`](../src/main/runtime/rpc/dispatcher.ts) checks the request and runs [`terminal-send-method.ts`](../src/main/runtime/rpc/methods/terminal/terminal-send-method.ts).
4. **Runtime.** `sendTerminal` runs [plugin hooks](../src/main/runtime/terminal/input/terminal-plugin-hooked-input.ts), [resolves the handle to a live PTY](../src/main/runtime/terminal/input/terminal-text-sends.ts) and passes the bytes to the [PTY controller](../src/main/ipc/pty/runtime/controller.ts). (A prompt for a running agent takes `sendTerminalAgentPrompt` instead.)
5. **Daemon client.** The PTY's provider, a [`DaemonPtyAdapter`](../src/main/daemon/providers/adapter/daemon-pty-adapter.ts), sends a `write` message from [`daemon-pty-session-input.ts`](../src/main/daemon/providers/adapter/daemon-pty-session-input.ts).
6. **Daemon.** [`daemon-request-router.ts`](../src/main/daemon/server/daemon-request-router.ts) hands it to the [`TerminalHost`](../src/main/daemon/terminal-host/terminal-host.ts), whose [session](../src/main/daemon/sessions/session.ts) writes to its [subprocess handle](../src/main/daemon/pty-subprocess/subprocess-handle.ts).
7. **PTY host.** [`rust-pty-handle.ts`](../src/main/pty/rust-pty-host/rust-pty-handle.ts) frames the bytes for `orca-terminal-host`, where [`pty_session.rs`](../native/orca-terminal-host/src/pty_session.rs) writes them to the PTY.

The output returns through the daemon's [stream batcher](../src/main/daemon/transport/stream/daemon-stream-data-batcher.ts) to [`bind-listeners.ts`](../src/main/ipc/pty/provider/bind-listeners.ts), which feeds the runtime ([`onPtyData`](../src/main/runtime/terminal/output/pty-output-ingestion-part.ts)) and then the window: [`payload.ts`](../src/main/ipc/pty/delivery/payload.ts) sends `pty:data`, the [preload bridge](../src/preload/api/terminal/pty-bridge-stream-and-serialization.ts) forwards it, and [`pty-dispatcher.ts`](../src/renderer/src/components/terminal-pane/pty-transport/delivery/pty-dispatcher.ts) hands it to the pane.

Other clients join the same path partway:

- Typing in a desktop pane sends `pty:write` to [`write.ts`](../src/main/ipc/pty/ipc/write.ts) and joins at step 5.
- A paired phone calls the same `terminal.send` over a WebSocket and joins at step 3.
- With a remote server selected, the CLI's request goes over a WebSocket to that `orcad`, which runs steps 3 to 7 on its own machine.
