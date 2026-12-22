# Upstream sync playbook (Q-116)

How to pull `stablyai/orca` into Quibo. Run it weekly: smaller gaps mean smaller merges.

**Expect conflicts.** The first sync with this playbook (Q-443) had 14 conflicted files with upstream 501 commits ahead, down from 39 before the branding layer.

## 1. Prepare

Use a clean, dedicated worktree. One-time setup, skipping the remote lines if `upstream` exists:

```sh
git remote add upstream git@github.com:stablyai/orca.git
git remote set-url --push upstream DISABLED_fetch_only
git config rerere.enabled true        # remembers your conflict resolutions
git config merge.conflictStyle zdiff3 # shows the common ancestor in conflicts
```

## 2. Merge

```sh
git fetch origin && git fetch upstream
git switch -c sync/upstream-$(date +%F) origin/main
git merge --no-ff upstream/main
git diff --name-only --diff-filter=U  # conflicted files
```

Merge, never rebase or cherry-pick.

## 3. Resolve conflicts

`ours` is Quibo, `theirs` is upstream. Resolve hunk by hunk. `git checkout --theirs <file>` replaces the whole file and silently drops every Quibo change in it.

| Conflict                                          | Rule                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `src/packages/quibo`, `docs/quibo`, Quibo plugins | Keep ours.                                                                                                                      |
| Text in `src/cli`, `src/shared`, `src/main`       | Take upstream's, name included. See [BRANDING.md](./BRANDING.md) for where the Quibo name is added.                             |
| User-visible text elsewhere                       | Take upstream's new wording and behavior, then re-apply the Quibo name. Keep the MIT credit. Don't rename internal identifiers. |
| Updater, reporting, star prompts, plugin catalogs | Keep the gates in `src/shared/upstream-services.ts`.                                                                            |
| Locale JSON in `i18n/locales`                     | Take upstream's whole file. Quibo's text lives in `i18n/quibo`; then run the commands below the table.                          |
| Tests                                             | Match the resolved code.                                                                                                        |
| `pnpm-lock.yaml`                                  | Take upstream's, then run `pnpm install` to re-add our dependencies.                                                            |
| Unsure                                            | Stop and ask. `git merge --abort` costs nothing but the resolutions not yet recorded.                                           |

After taking upstream's locale files, run `pnpm sync:localization-catalog`, `pnpm sync:localization-runtime-catalog` and `pnpm verify:localization-catalogs` (needs `bun`). They read Orca's catalogs with Quibo's on top and write only to `src/renderer/src/i18n/quibo`.

Those commands don't refresh the overlay when upstream rewords, removes or adds text. In every `i18n/quibo/<language>.json`:

- Reworded upstream: replace the entry with the new wording and the Quibo name, or the old wording keeps showing.
- Removed upstream: delete the entry.
- New upstream text that says "Orca": add an entry.

If `pnpm verify:quibo-factory-core:bundle` says the Factory plugin is stale, upstream changed a package it bundles. Run `pnpm generate:quibo-factory-core`.

Then `git add` the resolved files and `git commit`.

## 4. Verify

A clean merge can still bring back the Orca name or a new call to an upstream service. Review these:

```sh
# New "Orca" text that needs an entry in src/renderer/src/i18n/quibo, and new upstream URLs
git diff HEAD^1 HEAD -- src/renderer/src/i18n/locales/en.json | grep -E '^\+.*Orca'
git diff -U0 HEAD^1 HEAD -- src ':!*.test.*' | grep -E '^\+.*(stablyai|onorca)'
# Name-only edits to files whose text stays upstream's (must find none)
node config/quibo-branding/verify-upstream-text.mjs upstream/main src/cli src/shared src/main src/renderer/src/i18n/locales src/renderer/src/i18n/en-runtime-required.json
# New or changed workflows, which may run on the fork
git diff --stat HEAD^1 HEAD -- .github/workflows
# Fork changes outside Quibo-owned paths (report only, never fails)
node config/scripts/quibo-core-guard.mjs upstream/main
```

The guard already listed 2543 changed upstream files at the dry-run, mostly from the rebrand. Compare with the previous run and explain new entries; don't expect zero.

```sh
pnpm install
pnpm tc:node && pnpm tc:web && pnpm tc:cli
pnpm check:changed
```

Then launch the dev build with `ORCA_BACKGROUND_LAUNCH=1` and check over CDP that the Quibo panels load and the updater does not offer an upstream release.

## 5. Open the PR

```sh
git push -u origin HEAD
gh pr create -R omarjesusperezortiz/quibo --base main --head "$(git branch --show-current)"
```

A sync changes Orca files by design, so add the `orca-core-touch-ok` label or the `orca-boundary` check fails.

Wait for CI. Merge with **Create a merge commit**. Squash or rebase would lose upstream ancestry, and the next sync would hit the same conflicts again.

## Rollback

- **Merge not committed:** `git merge --abort`.
- **Committed, not merged into `main`:** close the PR and delete the sync branch.
- **Merged into `main`:** revert through a new PR:

```sh
git fetch origin && git switch -c revert-sync origin/main
git revert -m 1 <merge-commit-sha>
```

Git still considers the reverted upstream commits merged. Before the next sync, revert that revert (and fix the cause), or those changes will be missing.
