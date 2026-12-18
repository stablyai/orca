# Quibo Git workflow

Quibo is a fork of [Orca](https://github.com/stablyai/orca) (MIT).

## Remotes

| Remote     | Repository                  | Use                |
| ---------- | --------------------------- | ------------------ |
| `origin`   | `omarjesusperezortiz/quibo` | All pushes and PRs |
| `upstream` | `stablyai/orca`             | Fetch only         |

```sh
git remote add upstream git@github.com:stablyai/orca.git
git fetch upstream
```

## Branches

- `main` tracks `origin/main` and is the only long-lived branch. Never force-push it.
- One backlog task, one branch (`q-012-mcp-client`), one pull request into `main`.
- PR titles start with the task id: `Q-012: MCP client package`.
- `gh` defaults to the parent repository on forks, so always pass the target:

```sh
gh pr create --repo omarjesusperezortiz/quibo --base main
```

## Keeping the fork mergeable

- Quibo code lives in `src/packages/quibo` and `resources/plugins/quibo-*`.
- Keep edits to Orca files small and isolated.
- Bring upstream changes in through a merge commit on a `sync/upstream-YYYY-MM-DD` branch and
  review it as a pull request. Do not rebase `main`.
