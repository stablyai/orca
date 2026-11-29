# Kairo Engineering Directives

Kairo is Studio Saelix's independent product built on the MIT-licensed Orca codebase (Copyright (c) 2026 Lovecast Inc.). It retains Orca's interactive development environment and is intended to succeed Bosun as Studio Saelix's autonomous software factory. These directives govern all Kairo development and refine, not replace, the upstream rules in this file. Interactive development exists today; factory capabilities are direction, not shipped functionality. Preserve [`LICENSE`](./LICENSE) and upstream copyright and provenance notices.

1. **Reuse before implementation.** Discover existing implementations before introducing functionality; follow [Reuse Before Reimplementing](#reuse-before-reimplementing).
2. **Extend before rewriting.** Preserve working upstream infrastructure unless a demonstrated reason justifies replacement.
3. **Remove before duplicating.** Never add competing implementations or parallel sources of truth for the same responsibility.
4. **Measure before optimizing.** Optimize only demonstrated bottlenecks; no speculative performance work.
5. **Single execution authority.** Each autonomous mission has one authoritative lifecycle owner. Agents and supporting services execute delegated work and must not independently orchestrate the same mission.
6. **Operational usefulness first.** Prefer functional, reliable improvements over architectural perfection and speculative abstraction, without relaxing existing safety, design, or quality requirements.
7. **Token and development efficiency.** Keep changes focused, investigations targeted, context use reasonable and validation proportional to risk. Never waive the required `check:changed` gate or CI, and never trade correctness or security for cost.
8. **Technology pragmatism.** Retain the existing stack. Introduce Rust or other technologies only for measurable benefits or concrete architectural requirements; no blanket migration.
9. **Local-first and subscription-first.** Prefer locally executed agents and existing user subscriptions. Do not make paid APIs, hosted services or cloud dependencies mandatory; existing remote and cloud integrations remain optional and supported.
10. **Provider neutrality.** Keep agent engines, models, issue trackers, Git providers and integrations replaceable through existing or justified boundaries.
11. **Upstream awareness.** Minimize unnecessary divergence from Orca, preserve provenance and licensing, and adopt worthwhile upstream improvements selectively.
12. **Backward compatibility where economical.** Preserve desktop, remote, CLI, web and mobile capabilities, and Orca mobile protocol compatibility where practical.
13. **Evidence-based delivery.** Agent assertions alone do not establish completion of safety-critical or verification-sensitive work; provide reproducible evidence under the existing test policy.
14. **Intentional code retirement.** Remove superseded implementations, dependencies, flags and configuration after migration; retain compatibility only while its cost is justified and bounded.
15. **Security and privacy by default.** Preserve security boundaries, avoid unauthorized external communication, protect credentials and never silently weaken production security.
16. **Incremental delivery.** Prefer small, independently verifiable changes that keep the application operational.

Where guidance overlaps, apply the upstream rule and the Kairo directive together; neither weakens the other. Local-first does not remove Orca's remote-host support, and economical compatibility does not justify permanent dead paths.

# Checks

- **Gate**: `pnpm check:changed` runs format, lint, typecheck, the tests that import your changes, and the ratchets your paths select, and prints only failures. Run it once when you are done editing (and again after a rebase or fix), then push. A pass is cached, so don't rerun it "to be sure", and don't also run `pnpm tc`, `pnpm lint`, or the full suite. Never `--no-verify`.
- **While iterating**: run only what you touched: `pnpm test <file.test.ts> --maxWorkers=2`, `pnpm tc:node|tc:web|tc:cli`, `pnpm exec oxlint <files>`, `pnpm exec oxfmt --write <files>`. Transitive tests and the full suite are CI's job ([details](.github/CONTRIBUTING.md#targeting-local-tests)).
- Run checks in the foreground with `timeout 900`. Don't background them and poll with `sleep`.
- Stacked PRs: `ORCA_CODE_QUALITY_BASE=<ref>` or `--base=<ref>`; `--base=HEAD` covers only uncommitted edits.
- CI: `gh pr checks --watch` or `gh run watch <id> --compact --exit-status` (no polling). Read failures with `gh run view <id> --log-failed`; for long logs, filter with `grep -nE "error|FAIL|✗"` instead of tailing.

# Repo Rules

- Ensure main is always releasable
- Never break the CI. If it's broken, merge fixes.
- **Tests are the exception.** Prove a change by running it (app via CDP screenshot, CLI, script), not by committing a test. Commit one only for logic where a silent regression is costly: parsers/codecs/round-trips, security boundaries (escaping, path traversal, auth, crypto), persistence/migrations/data loss, concurrency or state-machine invariants, cross-platform paths. It must call real code with minimal mocks, hardcode its expectations, and fail if the fix is reverted; prefer one invariant over many examples. Never test UI behavior ("button does X"), wiring/IPC glue, mock calls, copy, constants, or timing. Critical user flows belong in the golden E2E journeys (`tests/e2e/golden-journeys`), not unit tests. Delete low-value tests you touch instead of updating them. Perf contracts: `*.performance.test.*` only ([rules](./docs/agents-md-refs/test-antipatterns.md#perf-contracts)); more in [anti-patterns](./docs/agents-md-refs/test-antipatterns.md).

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

# Code Style

## Reuse Before Reimplementing

Before writing new logic at any scale extend or generalize it instead of building a parallel version.

## Avoid Comments

- Only use when code does not describe
- BE CONCISE. 1 LINE if possible (why not how)

## File and Module Naming

Never use vague names like `helpers`, `utils`, `common`, `misc`, or `shared-stuff` for files, folders, or modules. They carry zero info and tend to become dumping grounds. Name files after what they _actually_ contain — prefer the concrete domain concept (e.g. `tab-group-state.ts`, `terminal-orphan-cleanup.ts`) over the generic role (`tabs-helpers.ts`, `terminal-utils.ts`). If you find yourself reaching for `helpers`, the file probably has more than one responsibility and should be split, or there's a better name hiding in the code that describes what the functions operate on.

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
