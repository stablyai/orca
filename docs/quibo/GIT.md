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
- CI (`orca-boundary` in `quibo-ci.yml`) fails a pull request that changes or adds files outside
  Quibo-owned paths, unless they are listed in `config/quibo-orca-hooks-allowlist.txt`. A path is
  Quibo-owned if it contains `quibo` or is listed in `config/scripts/quibo-core-guard.mjs`.
  Check locally, after committing: `node config/scripts/verify-quibo-orca-boundary.mjs origin/main`.
- For a justified exception, including upstream syncs, add the `orca-core-touch-ok` label and re-run
  the failed job. New allowlist entries only take effect once merged into `main`.
- Bring upstream changes in through a merge commit on a `sync/upstream-YYYY-MM-DD` branch and
  review it as a pull request. Do not rebase `main`.
