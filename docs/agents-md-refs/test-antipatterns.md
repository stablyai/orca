# Test anti-patterns

Default to no test, including for bug fixes: prove the change by running it. In December 2026 we deleted 5,700 of 9,100 test files for breaking these rules.

## Before adding a test

Any "no" means don't add it:

1. Can you name the costly regression it catches: data loss, a security hole, a race, a wire/parser break, or a cross-platform path bug?
2. Does it call the real entry point, with few mocks?
3. Are the expected values hardcoded, not computed by production code?
4. Does it fail when your change is reverted?
5. Is this the one cheapest layer that owns the behavior, with no existing test covering it?

Then add a case to the existing test file, not a new file per fix. A one-line fix gets about one case.

## Never write tests that

- Check UI: components, hooks, layout, class strings, copy or translations.
- Assert only mock calls, mock-supplied values, or fixtures the test built.
- Reimplement production logic, use it as the oracle, or mock the behavior under test.
- Assert almost nothing: lone `toBeDefined()`, `expect(a || b)`, unpinned `toThrow()`, spies that can't be reached.
- Pin constants, defaults, versions, schemas, inventories, counts or source text.
- Repeat one contract per layer, platform, locale or agent, or through a Cartesian `it.each`.
- Test third-party behavior (Radix, zustand, zod, i18next).
- Count internal work or assert timing, except in perf contracts.
- Reach into private state, or need production code that exists only for tests.
- Wait on real time or networks, or pass only because another import preloaded a lazy module.
- Use `vi.waitFor`, `vi.waitUntil` or `expect.poll` under fake timers before an exact "not yet" check: they move the fake clock by their interval (50 ms by default), the first two before every check and `expect.poll` after each failed one.

## Perf contracts

The only tests allowed to count work. A perf contract:

- lives in a `*.performance.test.{ts,tsx,mjs}` file, which `pnpm test:perf:contracts` (`config/vitest.performance.config.ts`) and its CI job select;
- names, in a comment, the incident it guards (PR number) and fails when that fix is reverted (show it in the PR);
- counts operations at the layer that owns the behavior (frames sent, store publications, our own listener registrations, admitted launches), against hardcoded values, and never wall time;
- for per-action I/O budgets (fs, RPC, SQLite), uses `countIo` and `expectIoAtScale` from `src/shared/testing/operation-count.test-support.ts` (attaching SQL/RPC seams via `io.spy` or `wrapIo`) with exact-equality literal ceilings at `N` and `10N`, so any added call fails CI until the same diff raises the literal;
- runs in seconds, with fake clocks.

No test outside those files may count work, and a perf contract may not test third-party behavior, reach into private state, or use test-only subclasses.
