# Upstream sync dry-run (Q-112)

Run on 2026-12-19: `git merge --no-commit --no-ff upstream/main` on a detached HEAD, then `git merge --abort`.

|                                       |                                               |
| ------------------------------------- | --------------------------------------------- |
| Fork / upstream / merge base          | `e1720c0651d` / `1eedf7a9223` / `3512efee0a4` |
| Commits ahead: upstream / fork        | 206 / 271                                     |
| Files changed upstream since the base | 1531                                          |
| Conflicted files                      | 25 (all content conflicts)                    |
| Locale JSON                           | 11 files, 104 hunks, 588 conflicted lines     |
| Code and tests                        | 14 files, 17 hunks, 256 conflicted lines      |

Line counts include both sides of each conflict.

**Verdict:** the Q-112 target (clean, or under 5 trivial lines in Orca core) is not met.

Code and test conflicts:

- `src/cli/artifacts/artifacts.ts`
- `src/cli/runtime/pairing/environment-pairing-exchange.ts`
- `src/cli/skills/skill-sharing.ts`
- `src/main/bots/bot-item-question-origin-post.test.ts`
- `src/renderer/src/components/artifacts/artifact-publish-flow.ts`
- `src/renderer/src/components/bots/items/BotItemActivityCard.test.tsx`
- `src/renderer/src/components/editor/combined-diff/review-controls/combined-diff-toolbar.tsx`
- `src/renderer/src/components/orca-profiles/OrcaSignInProgress.tsx`
- `src/renderer/src/components/settings/accounts/account-directory.tsx`
- `src/renderer/src/components/settings/advanced/BunAotRuntimeExperimentalSetting.tsx`
- `src/renderer/src/components/status-bar/resources/pty/ResourcePtyDetails.tsx`
- `src/shared/artifacts/artifact-sharing-gate.ts`
- `src/shared/remote-runtime/host-status/sharing-unavailable-on-host.ts`
- `src/shared/skills/sharing/agent-skill-sharing-gate.ts`

## Core-touch guard

`node config/scripts/quibo-core-guard.mjs [upstream-ref]` lists committed changes since the merge base that fall outside `src/packages/quibo`, `docs/quibo` and the Quibo plugins. It reports only and does not fail a build.

At the dry-run commit it listed 2543 changed upstream files and 47 added files. Most come from the rebrand commit `a8801816bdf` (2397 files).
