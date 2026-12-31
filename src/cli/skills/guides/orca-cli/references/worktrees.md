# Worktrees: exact selectors, folder workspaces, parents, other servers, projects, cleanup

## Pick the right workspace

```text
ORCA worktree ps --json
ORCA worktree ps --environment <server> --json
```

- `worktree ps` lists the visible workspaces of one Orca, folder workspaces too; `worktree list` leaves those out. With `truncated: true` a match can be missing; `--limit <totalCount>` completes the list.
- Copy a row's `address`: `address.worktree` for `--worktree` and `address.environment` for `--environment`. Never build one yourself, and never take a server name from `hostId`. If `address` is null, change nothing there and tell the user the reason in `addressUnavailable`.
- When an error says several workspaces match, nothing was changed. Pass the listed selector whose project and path fit the job. If it lists none, compare the rows of `worktree ps`. If you still cannot tell, ask the user.
- `active` is the innermost workspace around your folder, so inside a worktree in a folder workspace it is the worktree. For the folder, pass its `folder:<folderId>`.
- `worktree rm` can stop the workspace's agents and terminals even without `--force`, and then still fail. With `--force`, or for a folder workspace, success does not prove that they stopped.

## Folder workspaces

A folder workspace is a plain folder, not a Git checkout. Pass `folder:<folderId>`; an older Orca can take `path:` or `name:` for a worktree there.

```text
ORCA worktree set --worktree folder:<folderId> --comment '<status>' --json
ORCA worktree create --repo id:<repoId> --name <name> --parent-worktree folder:<folderId> --json
```

- The second makes a worktree that belongs to the folder. A folder has no project of its own, so name one with `--repo`.
- `worktree rm --worktree folder:<folderId>` makes Orca forget it; the files stay. An entry of a folder project with `taskFolderMembers` in `worktree list` holds Git checkouts: removing the entry deletes them from the disk, and `worktree rm` cannot keep them. Their merged branches that Orca made can go too, even without `--delete-branch`.

## Parents

```text
ORCA worktree set --worktree <selector> --parent-worktree <selector> --json
ORCA worktree set --worktree <selector> --no-parent --json
```

Orca looks for the parent on the server where the child is; only `active` and `current` always mean this computer. When the two are on different servers, say where the parent is:

```text
ORCA worktree create --environment local --name <name> --parent-worktree '<address.worktree>' --parent-environment <address.environment> --json
ORCA worktree create --environment <server> --repo id:<repoId> --name <name> --parent-worktree active --json
```

The first makes a child here of a parent on a server, the second a child on a server of the workspace you are in. `worktree set` takes the same parent flags. `local` in an address means the computer that runs the command, so never pass such an address to an agent on another computer.

## Projects

On this machine or a paired server, look for the checkout in `repo list`, or take the ID from `project list` and check its paths with `project setups`. Check known paths on disk too. If the checkout exists but Orca doesn't list it, register it with `repo add`. Use `project setup-clone` only when the target host has no checkout.

- For an SSH target, use the desktop app to register an existing checkout or clone a missing one. `repo add` reads the path on the connected Orca server.
- On this machine, use `--environment local` even with `--host local` so an inherited server selection can't redirect the command.
- For a paired server, replace `--environment local` with `--environment <server>` in the examples below and `--host local` with `--host runtime:<environment-id>` for `project setups` and `project setup-clone`. Use absolute paths on that server.

```text
ORCA repo list --environment local --json
ORCA project list --environment local --json
ORCA project setups --environment local --host local --project <id> --json
ORCA repo add --environment local --path <absolute path> --json
ORCA repo add --environment local --path <absolute path> --kind folder --json
ORCA project setup-clone --environment local --host local --project <id> --url <clone-url> --destination <parent-directory> --json
```

- Match the project ID to the URL (for example, `github:stablyai/orca` for `https://github.com/stablyai/orca.git`). Orca creates the repo folder inside `--destination`.
- `--kind folder` is for a folder that is not a Git repository, or that holds several.

```text
ORCA repo hide --repo id:<repoId> --json
ORCA repo set --repo id:<repoId> --external-worktree-visibility show --json
ORCA repo set --repo id:<repoId> --browser-profile <id> --json
ORCA repo set-base-ref --repo id:<repoId> --ref origin/main --json
```

- `hide` takes a project out of the sidebar and stops nothing; `unhide` brings it back. On a paired server both apply to everyone connected to it.
- `--external-worktree-visibility` shows or hides worktrees that Orca did not make; a worktree's own setting still wins. `--browser-profile` takes an id from `ORCA tab profile list`. `inherit` undoes either.
- `set-base-ref` changes the default start of the project's later worktrees.

## Cleanup

```text
ORCA workspace cleanup preview --json
ORCA workspace cleanup rules --json
ORCA workspace cleanup report --json
```

These three only read. In `preview`, `rows[].evaluation` says what the user's rules would remove if they ran now, and why the rest stays; use it to answer what could go.

`ORCA workspace cleanup run --json` applies the rules now: it checks each workspace again and removes what still matches. `ORCA workspace cleanup rules set --rule <rule> --on|--off --json` changes one rule for the whole host; a project's own setting still wins. A rule turned on can remove workspaces later by itself.

In a general cleanup of Git worktrees or folders, never delete one that `ORCA worktree ps` lists for the same host, wherever it lies, unless the user asked to remove that workspace; compare real paths, not links. A missing row does not prove a folder is free: Orca can hide a worktree, `truncated: true` cuts the list, and hosts in `hostScope.omittedHostIds` were not read. When in doubt, keep it and tell the user.
