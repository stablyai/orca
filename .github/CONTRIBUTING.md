# Contributing to Orca

Thanks for contributing to Orca.

> [!IMPORTANT]
> **Outside contributors: every PR must link an issue, or it will not be reviewed.** Find or [open an issue](https://github.com/stablyai/orca/issues/new/choose) first, then put `Fixes #123` in the PR description. `Refs #123` does not count. Maintainers are exempt.

Found a security vulnerability? Do not open a public issue or PR; report it privately as described in [`SECURITY.md`](https://github.com/stablyai/orca/blob/main/.github/SECURITY.md).

## Local Setup

Install Node 24 (24.16.0 or later), the pnpm version in `packageManager` in [`package.json`](https://github.com/stablyai/orca/blob/main/package.json), and the Bun version in [`config/.bun-version`](https://github.com/stablyai/orca/blob/main/config/.bun-version). `pnpm install` compiles native modules, so you also need a C++ toolchain and Python 3 (Xcode Command Line Tools on macOS, Visual Studio Build Tools on Windows, `build-essential` and Electron's libraries on Linux).

```bash
pnpm install
pnpm -C mobile install --frozen-lockfile   # mobile/ has its own lockfile; build and lint need it
pnpm dev
```

`pnpm dev` in a linked Git worktree uses its own profile and ports, so instances in different worktrees run side by side.

For repeated background launches in a checkout where you own `out/`, set `ORCA_BACKGROUND_LAUNCH=1` and `ORCA_DEV_BUNDLE_REUSE=1` for `pnpm dev`. An unchanged CLI, main process and preload can skip compilation after verification. The renderer still supports hot reload. A first launch does extra verification work. Leave reuse off when another build may write to the same checkout during the session.

See [`docs/development.md`](https://github.com/stablyai/orca/blob/main/docs/development.md) for per-OS packages, Corepack and Windows notes, dev profiles and seeding, cross-architecture and Linux (Docker) builds, and troubleshooting.

## Your First Change

Follow these steps, and open a guide when a step names it. Where two guides disagree, [`AGENTS.md`](https://github.com/stablyai/orca/blob/main/AGENTS.md) wins.

1. **Pick something small.** Outside contributors need an issue; some are labeled [good first issue](https://github.com/stablyai/orca/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Make a branch for it.
2. **Find the place.** [Where does X go?](https://github.com/stablyai/orca/blob/main/docs/ARCHITECTURE.md#where-does-x-go) lists common changes. There are guides for [a setting](https://github.com/stablyai/orca/blob/main/src/shared/settings/README.md) and for [an RPC method](https://github.com/stablyai/orca/blob/main/docs/ARCHITECTURE.md#adding-an-rpc-method).
3. **Change the code.** Text in the app window and on the phone is written as `t('some.key', 'English text')`. Do not edit a language file by hand. To change or translate a text, put it in a JSON file such as `{"en": {"some.key": "New text"}, "de": {"some.key": "Neuer Text"}}` and run `node config/scripts/locale-catalog/apply-translation-delta.mjs --replace <file>`, with `--surface mobile` for the phone. If you change English, also change it everywhere the key is in the source, add the translations the command prints, and run it again. A new text goes through the sync below first. Then, for new and changed text, run `pnpm sync:localization-catalog` for the desktop, `pnpm sync:mobile-localization` for the phone. Run `pnpm sync:localization-runtime-catalog` only when a check asks for it or the app still shows your old text, because it can also change entries that are not yours. New text in `src/shared/` needs its file listed in [`localization-surfaces.mjs`](https://github.com/stablyai/orca/blob/main/config/scripts/localization/catalog-validation/localization-surfaces.mjs) first.
4. **Look at it.** `pnpm dev` runs the app. Some components have a fixture, which gives you a picture without the app: `pnpm fixtures:shot --list` names them, and `pnpm fixtures:shot --once <id>` prints where it saved the picture. To try one function that does not need Electron, import it in a small script in the repository root, such as `try-it.ts`, and run `pnpm exec bun try-it.ts`. Delete the script before you commit.
5. **Check the types for your change.** For the settings example below, use `pnpm tc:web`. For other changes, pick the [typecheck that covers your edit](#checks-before-opening-a-pr).
6. **Leave tests out** unless your change needs one; [most do not](#checks-before-opening-a-pr).
7. **Commit, then run `pnpm check:changed` once.** Push, and open a pull request with [every section of the template](#pull-requests) filled in.

To practice steps 3 to 5, change the description text in [`AppearanceStatusBarSetting.tsx`](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/settings/appearance/AppearanceStatusBarSetting.tsx). Then run `pnpm fixtures:shot --once settings/appearance/AppearanceStatusBarSetting:narrow` and find your text in the picture.

## Branch Naming

Use a clear, descriptive branch name that reflects the change, such as `fix/ctrl-backspace-delete-word`, `feat/shift-enter-newline`, or `chore/update-contributor-guide`. Avoid vague names like `test`, `misc`, or `changes`.

## Code Guidelines

New to the code? Start with [`docs/ARCHITECTURE.md`](https://github.com/stablyai/orca/blob/main/docs/ARCHITECTURE.md): the processes, what each owns, and where new code goes.

- Keep changes scoped to a clear user-facing improvement, bug fix, or refactor.
- Orca targets macOS, Linux, and Windows. Guard platform-specific code with runtime checks, use `CmdOrCtrl` in Electron menu accelerators, show `⌘`/`⇧` labels on macOS and `Ctrl+`/`Shift+` elsewhere, and build paths with `path.join`. See [cross-platform support](https://github.com/stablyai/orca/blob/main/docs/agents-md-refs/cross-platform-support.md).
- Orca must work against local repositories, remote servers, and SSH worktrees. Do not assume a process, file, credential, shell, or network path exists only on the local machine.
- Keep generic behavior provider-neutral across CLI agents, integrations, and git providers; guard integration-specific logic behind explicit checks.
- Follow existing architecture, avoid unnecessary work in hot paths, clean up owned resources, and use concrete module names.
- Import `src/shared/` as `#shared/…` (for example `#shared/bot-types`) from `src/main`, `src/preload`, `src/renderer`, `src/cli`, `src/wsl-guest`, `tests` and `mobile`, and renderer files as `@/…`, instead of long `../../..` paths. A check fails when a change adds relative ones; it prints the command that rewrites them. `#shared/` finds only `.ts` files, so JSON and images stay relative. `src/shared` itself, `src/packages` and `cloud` cannot use these.
- Give each new translated text a key that says what it is for, like `settings.browser.clearCookiesConfirm`, never a hash; a check fails otherwise. See the [message ID policy](https://github.com/stablyai/orca/blob/main/config/i18n-translation-source.md#message-id-and-placeholder-policy).
- For UI work, follow [`docs/STYLEGUIDE.md`](https://github.com/stablyai/orca/blob/main/docs/STYLEGUIDE.md) and verify behavior across platforms, light/dark mode, and SSH latency.

### Type Declarations: Prefer `.ts` Over `.d.ts`

Put project-owned types in `.ts` files. `.d.ts` is reserved for ambient shims (e.g., `env.d.ts`). `skipLibCheck: true` applies to our own `.d.ts` files too, so an unresolved type reference there silently becomes `any`. CI enforces this for `src/preload/` and `src/shared/`.

## Checks Before Opening a PR

Run this once, right before pushing:

```bash
pnpm check:changed
```

It runs the checks your changed files need. CI runs the full lint, typecheck, test, and build, so you do not need to run those locally.

Give each concept one file, up to 500 code lines, and keep a helper with a single user in the file that uses it.

If you move or re-import main-process modules, `pnpm build:main-bundle` builds the Electron main and preload bundles as CI does, including the chunk checks. Local desktop builds reuse a target's output from any worktree of the clone when nothing it is built from changed; `ORCA_BUILD_OUTPUT_CACHE=0` forces a rebuild.

While iterating, choose the typecheck that covers your edit.

| Editing                                                                          | Command                                               |
| -------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Renderer                                                                         | `pnpm tc:web`                                         |
| Main process or shared tests                                                     | `pnpm tc:node`                                        |
| CLI outside the bot evaluations                                                  | `pnpm tc:cli`                                         |
| `src/cli/bot-automation-eval/` or `src/cli/bot-orchestration-eval/`              | `pnpm tc --project=config/tsconfig.tc.bot-evals.json` |
| Phone app                                                                        | `pnpm -C mobile typecheck`                            |
| React Native tests                                                               | `pnpm -C mobile typecheck:tests`                      |
| Phone/host tests in [tsconfig.test.node.json](../mobile/tsconfig.test.node.json) | `pnpm -C mobile check:tests-typecheck`                |

Before you push, `pnpm check:changed` selects affected root projects. Running `pnpm tc` checks all root projects. Phone typechecks run separately, so use the relevant phone command after your last phone edit. The phone/host command also checks the React Native tests and builds desktop declarations.

Root checks use the pinned Bun with four threads per project and up to two projects at once. With CPU to spare, try `pnpm tc --bun-threads=8` (up to 16). Different thread counts use separate caches. The E2E lint check caps Bun at 16 threads.

Each worktree keeps its own incremental results in `.cache/typecheck/bun/` across pulls. A successful local project check shares an updated snapshot in the clone’s Git directory under `orca-cache/bun-typecheck-v1/`. A worktree missing that project’s cache can start from a compatible snapshot less than seven days old, even if the primary checkout is idle. Bun rechecks affected files. An ARM Linux job refreshes the separate PR cache from `main` hourly and on toolchain or dependency changes.

Only share caches between trusted worktrees. The checksum detects corruption, but anyone with write access to the clone can replace the snapshot. Set `ORCA_TYPECHECK_SHARED_CACHE=0` to disable both reading and publishing. For a cold check, also remove the worktree’s `.cache/typecheck/bun/` before running `pnpm tc`.

CLI builds use tsrs on Apple Silicon and supported Linux hosts. Set `ORCA_CLI_BUILD_COMPILER=bun` to use Bun checking and TypeScript emission instead.

Do not add tests by default, including for bug fixes: add one only for logic where a silent regression is costly (parsers, security boundaries, data integrity, concurrency invariants), never for UI behavior or wiring; see [test anti-patterns](https://github.com/stablyai/orca/blob/main/docs/agents-md-refs/test-antipatterns.md). If your change affects UI or interaction behavior, verify it on the platforms it could impact.

### Targeting Local Tests

`pnpm test:targets` previews the direct unit test files that `pnpm check:changed` would select for the current diff. It includes committed changes since the merge base, staged and unstaged edits, and untracked files. It starts no test workers and leaves the preflight cache alone.

Pass repository-relative files to preview specific edits, even before changing them. Use `--base=HEAD` for just the working tree and index, or `--json` for a path array.

The list follows preflight’s direct import and colocated test rules. It can include mobile tests for shared code. Mobile-only changes can return an empty list because they use separate CI jobs. Dynamic dependencies and transitive imports can also need additional tests.

```bash
pnpm test:targets src/shared/automations/scheduling/automation-schedule-parsing.ts
pnpm test:targets --base=HEAD --json
```

Use `pnpm test`, not raw `vitest`: only it keeps the transform cache that makes repeat runs fast.

```bash
pnpm test src/shared/automations/scheduling/automation-cron-input-validation.test.ts --maxWorkers=2
pnpm test:changed src/main/runtime --maxWorkers=2   # staged, unstaged, and untracked changes
pnpm test --changed=origin/main --maxWorkers=2      # also commits since the merge base
```

Affected tests follow Vitest's static import graph, so run suites explicitly for dynamic imports, fixtures, or subprocess inputs. Local affected tests do not replace CI. If a file passes alone but fails after others, add `// @orca-isolated-worker` to it.

### Cross-Version Wire Tests

The cross-version wire tests load source from older Orca releases, and an affected run can include them. Without full history and release tags they fail with `could not resolve ref`. If your clone is shallow, fetch its history from the remote you cloned, usually `origin`.

```bash
git fetch --unshallow origin
```

Fetch Orca's upstream tags before running the tests.

```bash
git fetch --tags https://github.com/stablyai/orca.git
pnpm test tests/e2e/cross-version-wire
```

## Pull Requests

Fill in every section of [`.github/pull_request_template.md`](https://github.com/stablyai/orca/blob/main/.github/pull_request_template.md): an ELI5, what changed and why, a linked issue (`Fixes #123`, [required for outside contributors](#contributing-to-orca)), a before and after (screenshots or videos) for any UI or behavior change (only if there is truly no visual or interaction change, write exactly `N/A` and briefly say why), how you tested it, the risk, its performance impact (one line such as `None, because …` is fine when nothing gets slower or heavier), and under Review a short summary from your AI coding agent covering cross-platform, SSH/remote, agent and integration compatibility, performance, UI quality, and security. Keep each PR small and focused on one topic.

Version bumps, tags, and releases are maintainer-managed. Do not include release version changes unless a maintainer asks. Maintainers cut releases with the [Cut Release](https://github.com/stablyai/orca/actions/workflows/release-cut.yml) workflow.

### Community PRs

We genuinely appreciate every contribution and will always credit you (with co-authorship where appropriate and a link back to your PR)—even when we don't merge your PR directly. To keep AI-assisted shipping fast, maintainers often take your idea or fix and adapt or re-implement it in a fresh PR rather than going back and forth on the original PR first.

## Getting Help

Ask questions on [Discord](https://discord.gg/fzjDKHxv8Q), or open an [issue](https://github.com/stablyai/orca/issues/new/choose) for bugs and feature requests.
