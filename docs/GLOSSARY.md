# Glossary

Words the code uses with a special meaning, each with the file that defines it. For how the processes fit together, see [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## Projects and workspaces

| Word             | Meaning                                                                                                              | Defined in                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Repo             | One folder added to Orca on one host. Its `kind` is `git` or `folder`, so a repo is not always a Git repository.     | [`repo-types.ts`](../src/shared/repository/repo-types.ts)                                |
| Project          | What the user sees as one project. It can have a repo on several hosts; each of those is a **project host setup**.   | [`project-types.ts`](../src/shared/project/project-types.ts)                             |
| Workspace        | A place to work: either a worktree or a folder workspace. A **workspace key** is `worktree:<id>` or `folder:<id>`.   | [`workspace-scope.ts`](../src/shared/workspace/identity/workspace-scope.ts)              |
| Worktree         | A checkout of a repo. The main checkout counts too. Its id is `<repoId>::<path>`; build it with `composeWorktreeId`. | [`types.ts`](../src/shared/worktree/types.ts), [`id.ts`](../src/shared/worktree/id.ts)   |
| Folder workspace | A workspace that is a plain folder instead of a repo's worktree. It may hold checkouts of several.                   | [`folder-workspace-types.ts`](../src/shared/folder-workspaces/folder-workspace-types.ts) |
| `worktreeId`     | Often holds any workspace's id, not only a worktree's. Check before you split it into a repo and a path.             | [`workspace-layout-model.ts`](../src/shared/workspace-layout/workspace-layout-model.ts)  |
| Person workspace | A teammate's own workspace inside a bot that is shared with them. Its key starts with `person:`.                     | [`person-workspace-key.ts`](../src/shared/workspace/identity/person-workspace-key.ts)    |

## Tabs and terminals

| Word        | Meaning                                                                                                                                              | Defined in                                                                                                                                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tab         | One entry in a tab bar: a terminal, editor, browser, chat and so on.                                                                                 | [`tab-types.ts`](../src/shared/workspace-layout/tab-groups/tab-types.ts)                                                                                                                 |
| Tab group   | A tab bar and the area below it. Splitting the window makes more groups.                                                                             | [`tab-types.ts`](../src/shared/workspace-layout/tab-groups/tab-types.ts)                                                                                                                 |
| Pane        | One terminal inside a terminal tab, which can be split into several.                                                                                 | [`terminal-tab-types.ts`](../src/shared/workspace-layout/terminal-tab-types.ts)                                                                                                          |
| Leaf        | The end of a split tree. In a terminal tab's tree it is a pane, named by `leafId`; in the window's tree it is a tab group.                           | [`terminal-tab-types.ts`](../src/shared/workspace-layout/terminal-tab-types.ts), [`tab-types.ts`](../src/shared/workspace-layout/tab-groups/tab-types.ts)                                |
| Pane key    | `<tabId>:<leafId>`. It stays the same when the app restarts or another process starts in the pane.                                                   | [`stable-pane-id.ts`](../src/shared/workspace-layout/stable-pane-id.ts)                                                                                                                  |
| PTY         | The operating system's pseudo-terminal, with the shell or agent running in it. A sleeping pane has none.                                             | [`rust-pty-handle.ts`](../src/main/pty/rust-pty-host/rust-pty-handle.ts)                                                                                                                 |
| Incarnation | One run of a PTY. A PTY id can be used again, so compare incarnations before acting on an old one.                                                   | [`pty-incarnation.ts`](../src/shared/terminal/pty/lifecycle/pty-incarnation.ts)                                                                                                          |
| Handle      | The name the CLI and agents use for a terminal, such as `term_…`. The runtime gives it out. It is not the pane key or the PTY id.                    | [`terminal-handles.ts`](../src/main/runtime/terminal/identity/terminal-handles.ts)                                                                                                       |
| Surface     | What something is shown in. When launching an agent: `chat` or `terminal`. In the runtime's terminal code: a terminal tab or pane as clients see it. | [`agent-launch-surface.ts`](../src/shared/agent-launch/contracts/agent-launch-surface.ts), [`terminal-surface-index.ts`](../src/main/runtime/terminal/surface/terminal-surface-index.ts) |

## Hosts and processes

| Word          | Meaning                                                                                                                                | Defined in                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Host          | The machine that work runs on. Its **execution host id** is `local`, `ssh:<target>` or `runtime:<environment>`.                        | [`execution-host.ts`](../src/shared/execution-host/execution-host.ts)                                        |
| Runtime       | The part of Orca that owns projects, workspaces, terminals and agents on one machine.                                                  | [`orca-runtime.ts`](../src/main/runtime/orca-runtime.ts)                                                     |
| Paired server | Another Orca runtime this app has saved a connection to. The code calls it a **runtime environment**.                                  | [`runtime-environment-schemas.ts`](../src/shared/remote-runtime/host-catalog/runtime-environment-schemas.ts) |
| `orcad`       | The runtime as a server, without Electron.                                                                                             | [`src/main/orcad/`](../src/main/orcad)                                                                       |
| Daemon        | The separate process that keeps terminals running while the app restarts. Not `orcad`.                                                 | [`src/main/daemon/`](../src/main/daemon)                                                                     |
| Relay         | Today, the cloud service that connects phones to a host. In `src/main/ssh/legacy-relay/`, the program older versions ran on SSH hosts. | [`cloud/`](../cloud/README.md), [`legacy-relay/`](../src/main/ssh/legacy-relay/README.md)                    |

## Agents

| Word                | Meaning                                                                                                                                          | Defined in                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Structured session  | An agent Orca talks to directly and shows as a chat, without a terminal.                                                                         | [`agent-session-record.ts`](../src/shared/agent-session/lifecycle/agent-session-record.ts)                  |
| Lead                | The main agent in a pane or chat, as opposed to the subagents and commands it started. Also written `mainAgent`.                                 | [`main-agent-status.ts`](../src/shared/agent-status/lifecycle/main-agent-status.ts)                         |
| Child work          | Those subagents, commands and monitors. A lead that has finished is not shown as done while any of them run.                                     | [`agent-status-child-work.ts`](../src/shared/agent-status/child-work/agent-status-child-work.ts)            |
| Coordinator, worker | A coordinator is an agent that hands tasks to other agents; each of those is a worker.                                                           | [`orchestration-records.ts`](../src/main/runtime/orchestration/db/orchestration-records.ts)                 |
| Lane                | Usually a queue whose jobs run in order, next to other lanes. Each chat has one for writes to its saved history. On a board, a lane is a column. | [`journal-sql-database.ts`](../src/main/native-chat/agent-session-journal/database/journal-sql-database.ts) |
| Agent hook          | A hook, plugin or extension Orca installs into an agent so that it reports what it is doing.                                                     | [`agent-hooks/`](../src/main/agent-hooks/README.md)                                                         |
| Bot                 | A saved agent with a name, a home folder and its own chats.                                                                                      | [`bot-record-schemas.ts`](../src/shared/bots/core/bot-record-schemas.ts)                                    |

## Checks

| Word    | Meaning                                                                                                                     | Defined in                                                 |
| ------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Ratchet | A check that stops a pattern from spreading. The uses that already exist are in a **baseline** list, which may only shrink. | [all of them](../config/scripts/static-analysis/README.md) |
