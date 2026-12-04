# Fix for stablyai/orca #56795 (revised) — bound concurrently running usage-limit resumes

## Signal used for "turn ended"

The existing `agentHasOpenWork(id, fence)` dep — the same "does this child still owe work" check the rest of `agent-session-wire` already uses (it backs the idle sweep's `structuredAgentSessionChildHasOpenWork` and the account-hold logic).

- Wired in `src/main/native-chat/agent-session-wire/recovery/structured-agent-session-host-background.ts:162` (already existed; no new mechanism was invented).
- The sweep records the resumed turn's fence and releases on it in `structured-agent-session-usage-limit-continue.ts:338-348` (`releaseFinishedResumes`).
- The fence comes from `sendUsageLimitContinue`, which now returns `result.fence` (`structured-agent-session-usage-limit-send.ts:98`). I verified `result.fence` equals the resumed child's fence with a temporary diagnostic against the real rig: `cutFence=1 sentFence=1 childFence=1`, so `agentHasOpenWork(id, result.fence)` correctly tracks "the resumed turn is still running" → "it has finished".

`agentHasOpenWork` returns `false` once the turn at that fence has no more open work (it ended, or a newer turn superseded it); a read that throws (a closed journal, a vanished session) is caught and also releases the slot.

## Max hold time

`USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS = 15 * 60_000` (15 minutes), at `structured-agent-session-usage-limit-continue.ts:34`.

Why 15 minutes: it is long enough that a normal resumed turn (the reporter saw turns of "minutes") reports its end well before the bound — so the cap meaningfully bounds concurrently _running_ turns — yet short enough that a turn that never reports an end (or a chat that closes without a turn-end event) cannot hold a slot forever. A turn that genuinely runs past the bound releases its slot at 15 minutes, which is the deliberate trade-off that keeps a stuck turn from stalling the whole fleet.

## Final commit and branch

- Commit SHA: `662b9cc933c` — `fix(usage-limit): bound concurrently running usage-limit resumes and gate on memory pressure` (squashed onto latest `stablyai/orca` `main`, `d0e7f13fe1e`).
- Branch: https://github.com/limezc/orca/tree/fix/usage-limit-continue

## Pull request

- URL: https://github.com/stablyai/orca/pull/57031
- Title: `fix(native-chat): bound concurrently running usage-limit resumes and gate on memory pressure`
- Check status at open: CI had not started; I am watching it (see "what is left").

## Verbatim test output

**New "agent stays busy" scenario on the pre-revision commit `96823bcdc94` (failing):**

```
 FAIL  |bun-shared| .../structured-agent-session-usage-limit-busy-demo.test.ts > usage-limit continue (pre-revision) > never runs more than the cap at once when resumed turns stay busy
AssertionError: expected 4 to be less than or equal to 2
 ❯ .../structured-agent-session-usage-limit-busy-demo.test.ts:93:30
```

(The pre-revision sweep releases a slot as soon as `agentTurnStarted` — "the agent process is ready" — so a live process frees the slot on the next 10 s pass and 4 resumed turns run at once against a cap of 2.)

**New + existing suites on the revised commit (passing), in Codespaces:**

```
 Test Files  4 passed (4)
      Tests  24 passed (24)
```

**Final gate in Codespaces, foreground:**

```
$ timeout 900 pnpm check:changed --base=HEAD~1
check:changed: 5 changed file(s) since HEAD~1 (d0e7f13fe1); running 28 check(s).
✓ typecheck (tsconfig.node, tsconfig.tc.web, tsconfig.cli, tsconfig.tc.bot-evals) (7.7s)
✓ format (0.1s)
✓ oxlint (0.3s)
✓ changed-code quality (8.6s)
✓ daemon-blocking-call-ratchet (3.7s)
✓ direct-link-open-ratchet (0.5s)
✓ unit tests (24.1s)
✓ bot-card-field-reader-ratchet (19.4s)
✓ layout-writer-ratchets (8.6s)
✓ legacy-relay-fence-ratchet (5.6s)
✓ flaky-test-pattern-ratchet (21.8s)
✓ main-sync-fs-ratchet (29.5s)
✓ main-sync-spawn-ratchet (11.4s)
✓ main-blocking-api-ratchet (44.0s)
✓ memo-translate-subscription-ratchet (0.3s)
✓ max-lines-ratchet (1.5s)
✓ path-literal-ratchet (0.5s)
✓ recurring-timer-ratchet (2.2s)
✓ repo-host-read-ratchet (3.4s)
✓ ts-nocheck-ratchet (1.7s)
✓ unproven-pty-retirement-ratchet (1.9s)
✓ worktree-id-composer-ratchet (1.4s)
✓ runtime-electron-ratchet (10.0s)
✓ zod-prefer-lazy-ratchet (7.2s)
✓ test file runners (10.1s)
✓ main-blocking-helper-ratchet (87.9s)
✓ import boundaries (25.6s)
✓ localization extraction (48.2s)
✓ 28 check(s) passed in 138.2s.
```

## What changed (summary)

- `structured-agent-session-usage-limit-continue.ts` — `resuming` is now `Map<id, { at, fence }>`; the admission loop holds a slot until `releaseFinishedResumes` observes the turn finished (via `agentHasOpenWork`) or the max hold passes; `noteDeferred('resume-cap' | 'memory-pressure')` logs the deferral reason; the memory gate (`readSystemMemoryLevel() === 'critical'`) is unchanged.
- `structured-agent-session-usage-limit-send.ts` — returns the resumed turn's fence.
- `structured-agent-session-usage-limit-continue-deps.ts` / `structured-agent-session-host-background.ts` — removed the earlier `agentTurnStarted` ("agent process ready") dep; reused the existing `agentHasOpenWork` + `memoryLevel` deps.
- `structured-agent-session-usage-limit-resume-cap.test.ts` — 8 tests: cap held until the turn finishes and staggered oldest-first; oldest-cut-first ordering; deferral log; memory gate; small fleet resumes promptly; and release on turn end / max hold / chat close.

## What I could not do

- A real 150-session fleet was not reproduced; the cap is proven by the unit tests, not a live fleet run (Linux Codespaces only, as instructed).
- The memory-pressure gate is unit-tested with a fake `memoryLevel`, not against a genuinely pressure-loaded host (the helper's own parsing is covered by the pre-existing `system-memory-pressure.test.ts`).
- The scratch branches `fix/usage-limit-continue-ref` and `fix/usage-limit-continue-rel` do **not** exist on `limezc/orca` (HTTP 404), so there was nothing to delete; I left them alone.
- CI/review: the PR is open and I am watching its checks and any review; nothing had failed at the time of this report.
