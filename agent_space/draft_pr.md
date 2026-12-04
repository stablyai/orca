## ELI5

When a usage limit resets, Orca can automatically resume a chat that was parked waiting for it. Before this change, a bot with ~150 parked chats would wake them all up over a few minutes — 2 every 10 seconds — and each woken agent keeps running for minutes, so they pile up until the machine runs out of memory. Now Orca only keeps a small number of chats _actively running their resumed turn_ at once, waits for each to actually finish before waking the next, and pauses entirely when the machine is low on memory.

## What Changed

`StructuredAgentSessionUsageLimitContinue` (the 10 s sweep that sends automatic usage-limit continues) no longer limits itself to a flat **2 sends per pass**. It now keeps a set of sessions whose **resumed turn is still running** — sent, with their turn not yet finished — and admits at most `USAGE_LIMIT_CONTINUE_MAX_RESUMING` (2) at a time, oldest cut first. A slot is held until the resumed turn has _finished_, not merely until the agent process is up:

- The "turn finished" signal is the existing `agentHasOpenWork(id, fence)` dep (the same "does this child still owe work" check the rest of `agent-session-wire` uses): the sweep records the fence of the resumed turn (`sendUsageLimitContinue` now returns `result.fence`) and releases the slot when `agentHasOpenWork(id, fence)` reports no more open work (the turn ended, or a newer turn superseded it).
- A slot can never be held forever: it is released after `USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS` (15 minutes), and when the chat closes or the session disappears (the existing `retainShown` cleanup already drops closed chats).

Before each admission the sweep checks host memory via the existing `readSystemMemoryLevel()` and skips the pass while it reads `'critical'`. When a resume is deferred by either the cap or memory pressure, it logs `usage-limit deferred` with a `reason` (`resume-cap` / `memory-pressure`) through the normal logger (which also emits the standard `agentSession.usage-limit-continue` span).

Concretely:

- `recovery/structured-agent-session-usage-limit-continue.ts` — `resuming` map (id → { turn fence, sent-at }), the capped/staggered admission loop, the turn-finished release, the max hold, the memory gate, and the deferral log.
- `recovery/structured-agent-session-usage-limit-send.ts` — `sendUsageLimitContinue` returns the resumed turn's fence.
- `recovery/structured-agent-session-usage-limit-continue-deps.ts` + `recovery/structured-agent-session-host-background.ts` — drop the earlier "agent process is ready" signal and reuse the existing `agentHasOpenWork` + `memoryLevel` deps.

**Before:** a reset that freed many chats admitted 2 continues every 10 s regardless of how many agents were still running or how tight memory was, so a fleet's agents started at ~12/min and stayed running concurrently until the host thrashed.

**After:** at most 2 resumed turns run at once per host; the rest start in later passes oldest-first as earlier turns end, and no resume starts while the host is critically low on memory.

## Why

The old `USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2` was a _rate_ (sends per 10 s = 12/min — matching the reporter's 7–13/min), not a _concurrency_ bound. A "send" is only the journal admission of the continue message; the agent then runs for minutes. So 152 parked chats → ~12/min → ~150 agents running concurrently → the host swaps to a halt. The earlier revision held a slot only until the agent process was _ready_, which a live process reaches long before its turn ends, so it still collapsed to ~2 per pass; this revision holds the slot until the turn actually _finishes_, which is what bounds the pile-up of running agents. The memory gate is the backstop for when the host is already nearly exhausted.

Alternatives considered: (a) a renderer setting for the cap — rejected as a large UI/schema change outside this fix's scope, kept as a main-process constant; (b) a separate scheduler/timer — rejected in favor of reusing the existing 10 s sweep; (c) releasing on the agent process being "ready" — this is what the prior revision did and it does not bound running agents.

## Linked Issue

Fixes #56795

## Visual Proof

N/A — no visual or interaction change; this is a background-sweep scheduling change. The before/after is the throttling behavior itself, shown in the test output below (a fleet is throttled to the cap and staggered, where before it was an unthrottled flat rate).

## Testing

Ran in a GitHub Codespace (`limezc/orca`, branch `fix/usage-limit-continue`, Ubuntu 24.04 `standardLinux32gb`).

New `structured-agent-session-usage-limit-resume-cap.test.ts` (fake deps, driving `tick()` with a fake clock) plus the three existing usage-limit suites:

```
pnpm test structured-agent-session-usage-limit-resume-cap.test.ts \
  structured-agent-session-usage-limit-queue-recovery.test.ts \
  structured-agent-session-usage-limit-continue-cancel-race.test.ts \
  structured-agent-session-usage-limit-closed-chat.test.ts --maxWorkers=2

 Test Files  4 passed (4)
      Tests  24 passed (24)
```

Final gate, foreground:

```
timeout 900 pnpm check:changed --base=HEAD~1
✓ 28 check(s) passed in 138.2s.
```

The new tests assert: (1) a host with 5 chats due at one reset never has more than the cap _running_ at once, and the rest start oldest-first as earlier turns end (this fails on the pre-revision commit — it let 4 run against a cap of 2); (2) a slot is released when the turn ends, when the max hold time passes, and when the chat closes; (3) the deferral reason is logged; (4) no resume starts under simulated memory pressure and resumes continue once it clears; (5) a handful of chats all resume promptly in one pass. A real 150-session fleet was not reproduced in Codespaces; the cap is proven by the unit tests, not a live fleet run. Linux only.

- [x] I manually tested these changes locally
- [x] Automated tests added/updated, or explained why not below
- [x] Every added test fails without this change and avoids the [test anti-patterns](https://github.com/stablyai/orca/blob/main/docs/agents-md-refs/test-antipatterns.md)

## Performance

None in the hot path — this runs on the existing 10 s usage-limit sweep. Each pass reads `agentHasOpenWork` only for the (≤ 2) in-flight resumes and does one `readSystemMemoryLevel()` (a cheap in-process read). A real 150-session fleet was not reproduced in Codespaces; the cap is proven by the unit tests, not a live fleet run.

## Risk

**Level:** Low

The riskiest part is the new "hold a slot until the turn finishes" logic. A resumed turn that genuinely runs longer than `USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS` (15 minutes) releases its slot at the bound, so the cap no longer limits that session for the remainder of its turn — this is the deliberate trade-off that prevents a stuck turn from stalling the whole fleet, and it is why the constant is long enough to cover a normal resumed turn. The cut is consumed on send, so a turn that never starts is still bounded by the same hold. Back out with a plain revert; nothing persisted changes.

## AI Disclosure

<!-- external contributor -->

An AI coding agent through the OpenCode harness (model DeepSeek V4 Pro) implemented this change; details in the accompanying report.

## Review

Cross-platform: the memory helper is platform-guarded and defaults to `'none'` on unknown platforms or failed reads; no new native modules. SSH/remote: the change is in the local host's sweep and is host-scoped. Agents/integrations: behavior-neutral for the common small-fleet case. Performance: see above. UI: none. Security: none.

## Agent skill upstream boundary

- [x] Not applicable, or this change copies or mechanically translates no upstream skill-installer source, tests, fixtures, registry entries, path tables, comments, or documentation.

## Notes

Cross-platform, remote SSH, and mobile impact considered: N/A (main-process scheduling only).

## Checklist

- [x] This PR is small and focused
- [x] I explained what changed and why (ELI5, the user-facing before/after, the mechanism, and why over the alternatives)
- [x] I stated the risk: what could break, for whom, and how to back it out
- [x] Before/after screenshots or videos attached for UI changes, or `N/A` with reason
- [x] Self-reviewed for correctness, security, and performance
- [x] Cross-platform, SSH/remote, and path/shortcut impact considered (or N/A)
- [x] `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` pass (or CI will cover; local preferred)
