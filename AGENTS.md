# Never steal focus

- Run tests and agent-launched apps with `ORCA_BACKGROUND_LAUNCH=1`. Never show, focus or activate windows on the user's desktop; use CDP screenshots of hidden renderers.

# Checks

CI runs everything on every push, and this machine is shared with other agents. Local checks only catch what you'd be embarrassed to push.

- Run `pnpm check:changed` once, right before pushing. Never `--no-verify`.
- While iterating, run only what you touched: `pnpm test <file> --maxWorkers=2`, `pnpm tc:node|tc:web|tc:cli`, `oxlint`/`oxfmt` on your files. Never run the full suite or tests for code you didn't change. That's CI's job ([details](.github/CONTRIBUTING.md#targeting-local-tests)).
- If a check fails, fix the cause before re-running. If it fails twice, stop and report.
- **Never run raw `tsc`** (`tsc`, `npx tsc`, `node_modules/.bin/tsc`, `pnpm exec tsc`). Use `pnpm tc:node|tc:web|tc:cli` (or `node config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs --project=...` when avoiding `pnpm`), which runs incremental `bun check`.
- **Never run raw `vitest`** (`npx vitest`, `node_modules/.bin/vitest`, `node node_modules/vitest/vitest.mjs`, `pnpm exec vitest`): it silently runs on Node. Use `pnpm test <file>` (or `node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts <file>` when avoiding `pnpm`), which uses the pinned Bun and the transform cache.

# Architecture

[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) maps the processes, what each owns, and where new code goes.

# Repo Rules

- **Tests are the exception.** Prove a change by running it (app via CDP screenshot, CLI, script), not by committing a test. Commit one only for logic where a silent regression is costly: parsers/codecs/round-trips, security boundaries (escaping, path traversal, auth, crypto), persistence/migrations/data loss, concurrency or state-machine invariants, cross-platform paths. It must call real code with minimal mocks, hardcode its expectations, and fail if the fix is reverted; prefer one invariant over many examples. Never test UI behavior ("button does X"), wiring/IPC glue, mock calls, copy, constants, or timing. Critical user flows belong in the golden E2E journeys (`tests/e2e/golden-journeys`), not unit tests. Delete low-value tests you touch instead of updating them. Perf contracts: `*.performance.test.*` only ([rules](./docs/agents-md-refs/test-antipatterns.md#perf-contracts)); more in [anti-patterns](./docs/agents-md-refs/test-antipatterns.md).

# Renderer store

Use `useAppStoreKey`, `useAppStoreEntry` or `useAppStoreFields` from `@/store/use-app-store-keys` for reactive reads and `appStoreActions` for commands. See [store guidance](src/renderer/src/store/AGENTS.md) when editing a store reader or writer, including in components.

# Design System

All UI work — layout, color, typography, spacing, component selection, UX behavior — must follow [`docs/STYLEGUIDE.md`](./docs/STYLEGUIDE.md). Use the tokens defined in `src/renderer/src/assets/main.css` (the canonical source) and the shadcn primitives in `src/renderer/src/components/ui/`. Don't invent new color values, font sizes, or shadow tiers when a documented one already covers the role.

# Electron UI Validation

- Always run tests and agent-launched apps in the background with `ORCA_BACKGROUND_LAUNCH=1`.
- Never steal monitor focus or reveal test windows: no `show()`, `showInactive()`, `bringToFront()`, `app.focus()`, or OS activation. Use CDP screenshots of hidden renderers.
- Keep native-focus and visible-window tests paused on the user's desktop; run them on an isolated display or CI.
- Rebuild modified launch-policy code before running an app (stale build wrappers are not safe).
- Use the `$electron` skill and Playwright CDP for rendered Orca UI checks. Do not use computer-use for Orca UI validation.
- Rendered UI E2E checks need an explicit, reproducible viewport and state.
- Screenshot presentational components without Electron: `pnpm fixtures:shot <id>` ([fixtures](docs/agents-md-refs/component-fixtures.md)).
- Screenshots/GIFs: dev build with seeded data, fixtures or mockups only; never real data.

# Code Style

## Avoid Comments

- Only use when code does not describe
- BE CONCISE. 1 LINE if possible (why not how)

# First Class Citizens

Every change must consider these areas:

1. Cross-Platform Support (mac/linux/windows)
   - Guard platform-specific behavior at runtime; use platform-aware shortcuts, paths, and existing process wrappers. Before changing platform-specific code, processes, shells, shortcuts, paths, or native modules, read [`docs/agents-md-refs/cross-platform-support.md`](./docs/agents-md-refs/cross-platform-support.md).
2. Remote hosts
   - Features should work locally and on remote hosts
3. Mobile
4. Folder Workspaces
   - Don't assume every workspace is a git worktree.

# Footguns

## Git / GitHub

If changing code around `git`, `gh`, source-control, or review behavior read [`docs/agents-md-refs/git-workflow.md`](./docs/agents-md-refs/git-workflow.md).

# Fork Branch: Minimize Diff vs `origin/main`

- For this TRAE-support branch, keeping the diff relative to `origin/main` minimal and rebases easy takes priority over local size-budget checks and avoiding small local wrappers/entry edits.
- Exceeding the 300-line `max-lines` limit is allowed on this branch, including `max-lines` eslint-disable comments and `config/max-lines-baseline.txt` entries. Do not contort code, split wrappers into extra files, or add indirection just to stay under 300 lines, and treat `max-lines` / `max-lines-ratchet` failures from such allowed suppressions as non-blocking here.
- Prefer small, additive, single-line registrations in existing files and new `trae-*` files; never reformat, rename, or rewrite unrelated upstream lines.
