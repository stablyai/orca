import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { PtyLivenessVerdict } from '../../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import {
  doubaoAdapterEndLineNonce
} from '../../../../../../../../shared/agent-launch/startup/doubao-worker-adapter-contract'
import { noteWorkerStartProcessObservation } from './worker-start-process-facts'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * An env-carrier agent (doubao) carries its task on the launch line, so its readiness is the
 * launched process itself, not a TUI state: the adapter really ran with the carried env when the
 * pane's process is live, and a one-shot exit does NOT fail the start — the task was delivered,
 * and the attempt's outcome is settled later by a worker report or projected as
 * `finished_unverified`. This probes that liveness directly instead of waiting on TUI idle,
 * which an adapter-spawned one-shot process never reaches in production (its PowerShell host has
 * no agent-title rest signal), and which made real doubao worker-starts time out after 10 minutes.
 */
export type CarriedLaunchVerdict =
  | { kind: 'live' }
  | { kind: 'exited' }
  | { kind: 'unverifiable'; reason: string }

/** Poll interval for carried-launch probing and the background exit watcher. */
export const CARRIED_LAUNCH_POLL_MS = 500

/** How long after hand-over the exit watcher keeps listening for a one-shot process's end.
 *  One-shot tasks can legitimately run for hours, and an exit observed only after this window
 *  would leave the attempt's outcome at `outcome_unknown` instead of `finished_unverified`, so
 *  the watch outlasts any plausible task; it stops early once it records the exit. */
export const CARRIED_EXIT_WATCH_MS = 24 * 60 * 60_000

/** A single 'terminal_handle_stale' reject is not exit evidence: a renderer graph retirement
 *  also rejects in-flight handle-named waits once, and the terminal returns with the reloaded
 *  graph. Exit evidence needs the registry to keep missing the handle across this many
 *  consecutive polls — which happens only after the process ended, because the registry removes
 *  a terminal handle only then. */
export const CARRIED_STALE_CONFIRMATIONS = 2

/** How much of the pane screen the end-marker probe reads. The adapter's completion marker lands
 *  near the end of the pane output; 60 lines covers the CLI's output tail plus the prompt. */
export const CARRIED_PANE_END_PROBE_LINES = 60

/** Pane-screen end evidence: the adapter (doubao-worker-adapter.mjs) writes a completion line to
 *  stderr when the launched CLI ends, but a screen line alone is NEVER trusted as a process
 *  fact. A line is accepted only when BOTH hold: (1) it is a complete marker carrying a
 *  per-launch 16-hex nonce (fresh randomBytes per launch, never present in the child's env, so
 *  ordinary task output and previous rounds' markers cannot carry it), and (2) the adapter's
 *  receipt file <osTmp>/orca-doubao-adapter-exit/<nonce>.json exists — written only by the
 *  adapter process (the only holder of the nonce) — naming THIS terminal handle with a receipt
 *  time at or after this launch (`endedAt >= launchedAt`), which also rejects a previous
 *  round's receipt on a reused pane. The launch shell outlives the one-shot, so the pane's PTY
 *  never exits and this pair is the strongest obtainable proof of a finished process turn. A
 *  read failure, a missing/mismatched receipt, or a screen without a marker is an unknown,
 *  never end evidence (fail-open, same posture as probeCarriedExit). */
async function probeCarriedPaneEnd(
  runtime: Pick<OrcaRuntimeService, 'readTerminal'>,
  handle: string,
  launchedAt: number
): Promise<boolean> {
  try {
    const read = await runtime.readTerminal(handle, { screen: true, limit: CARRIED_PANE_END_PROBE_LINES })
    const nonces = new Set(
      read.tail.map((line) => doubaoAdapterEndLineNonce(line)).filter((n) => n !== null)
    )
    for (const nonce of nonces) {
      if (await adapterExitReceiptMatches(nonce, handle, launchedAt)) return true
    }
    return false
  } catch {
    return false
  }
}

/** Verify the adapter's exit receipt for a screen marker's nonce: the receipt must name this
 *  terminal handle and be written at or after this launch. Any read/mismatch failure keeps the
 *  screen line unproven (unknown), never end evidence. */
async function adapterExitReceiptMatches(
  nonce: string,
  handle: string,
  launchedAt: number
): Promise<boolean> {
  try {
    const receiptPath = join(tmpdir(), 'orca-doubao-adapter-exit', `${nonce}.json`)
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as {
      nonce?: unknown
      terminalHandle?: unknown
      endedAt?: unknown
    }
    return (
      receipt.nonce === nonce &&
      receipt.terminalHandle === handle &&
      typeof receipt.endedAt === 'number' &&
      receipt.endedAt >= launchedAt
    )
  } catch {
    return false
  }
}

/** One poll of the terminal's own exit wait. A resolve with an exit code is a proven exit; a
 *  'timeout' reject means the terminal survived the window (live); a 'terminal_handle_stale'
 *  reject means the registry no longer names the terminal right now — a process end causes that
 *  (the registry removes a handle only after its process ended), but a renderer graph retirement
 *  can mimic it once, so callers treat it as evidence only when it persists; a resolve without
 *  one (a disconnected PTY can resolve with status 'unknown') proves nothing either way; any
 *  other failure is an unknown too. */
async function probeCarriedExit(
  runtime: Pick<OrcaRuntimeService, 'waitForTerminal'>,
  handle: string | undefined,
  signal: AbortSignal | undefined
): Promise<'exited' | 'live' | 'stale' | 'unknown' | null> {
  if (!handle) return null
  try {
    const result = await runtime.waitForTerminal(handle, {
      condition: 'exit',
      timeoutMs: CARRIED_LAUNCH_POLL_MS,
      ...(signal ? { signal } : {})
    })
    if (result.satisfied) {
      return result.status === 'exited' ? 'exited' : 'unknown'
    }
    return 'live'
  } catch (error) {
    if (!(error instanceof Error)) return null
    if (error.message === 'timeout') return 'live'
    if (error.message === 'terminal_handle_stale') return 'stale'
    return null
  }
}

export async function waitForCarriedLaunch(args: {
  runtime: Pick<OrcaRuntimeService, 'getPtyLivenessVerdict' | 'waitForTerminal'>
  ptyId: string | null
  handle?: string
  timeoutMs: number
  signal?: AbortSignal
}): Promise<CarriedLaunchVerdict> {
  const { runtime, ptyId, handle, signal } = args
  const deadline = Date.now() + args.timeoutMs
  let last: CarriedLaunchVerdict = {
    kind: 'unverifiable',
    reason: ptyId ? 'the launch process has not been observed yet' : 'no launch PTY was recorded'
  }
  while (deadline - Date.now() >= CARRIED_LAUNCH_POLL_MS) {
    if (signal?.aborted) {
      return { kind: 'unverifiable', reason: 'the readiness wait was cancelled' }
    }
    // Sleep before probing: a budget that ends within the first interval is an expired budget, not
    // an observed launch — the background wait keeps probing from there.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CARRIED_LAUNCH_POLL_MS)
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
    })
    if (signal?.aborted) {
      return { kind: 'unverifiable', reason: 'the readiness wait was cancelled' }
    }
    last = carriedLaunchVerdict(ptyId, runtime.getPtyLivenessVerdict(ptyId ?? ''))
    if (last.kind === 'unverifiable') {
      const fallback = await probeCarriedExit(runtime, handle, signal)
      if (fallback === 'exited') {
        return { kind: 'exited' }
      }
      if (fallback === 'live') {
        return { kind: 'live' }
      }
      // 'stale', 'unknown' and null stay unverifiable here: readiness must not conclude from a
      // probe that could not decide, so the wait keeps polling until it has real evidence or
      // spends its budget.
    } else {
      return last
    }
  }
  return last
}

export function carriedLaunchVerdict(ptyId: string | null, verdict: PtyLivenessVerdict | null): CarriedLaunchVerdict {
  if (!ptyId || !verdict) {
    return { kind: 'unverifiable', reason: 'no launch PTY was recorded' }
  }
  if (verdict.status === 'live' && verdict.ptyIds.includes(ptyId)) {
    return { kind: 'live' }
  }
  if (verdict.status === 'exited') {
    return { kind: 'exited' }
  }
  return {
    kind: 'unverifiable',
    reason: 'reason' in verdict ? verdict.reason : 'the launch process could not be observed'
  }
}

/** Poll the launch PTY until the adapter is proven live or proven exited; unverifiable keeps
 *  polling, and only the caller's deadline ends the wait. Returns why the watch ended so the
 *  caller can fail a spent clock ('deadline') instead of leaving the start stuck. */
export async function watchCarriedLaunch(start: {
  runtime: Pick<OrcaRuntimeService, 'getPtyLivenessVerdict' | 'waitForTerminal'>
  ptyId: () => string | null
  handle?: string
  timeoutMs: number
  signal: AbortSignal
  deadlineSignal: AbortSignal
  onLive: () => Promise<void>
  onExited: () => Promise<void>
}): Promise<'live' | 'exited' | 'deadline' | 'cancelled'> {
  // The ptyId resolver can throw (a runtime_unavailable while a graph reload swaps the terminal
  // map): a watch must not die on that, or its start strands at awaiting_agent. Without an id
  // the verdict is merely unverifiable and the poll continues — the handle probes stay active —
  // and a persistent failure still ends at the caller's deadline.
  const resolvePtyId = (): string | null => {
    try {
      return start.ptyId()
    } catch {
      return null
    }
  }
  for (;;) {
    const verdict = await waitForCarriedLaunch({
      runtime: start.runtime,
      ptyId: resolvePtyId(),
      ...(start.handle !== undefined ? { handle: start.handle } : {}),
      timeoutMs: CARRIED_LAUNCH_POLL_MS,
      signal: AbortSignal.any([start.signal, start.deadlineSignal])
    })
    if (start.signal.aborted) {
      return 'cancelled'
    }
    if (start.deadlineSignal.aborted) {
      return 'deadline'
    }
    if (verdict.kind === 'live' || verdict.kind === 'exited') {
      if (verdict.kind === 'live') {
        await start.onLive()
      } else {
        await start.onExited()
      }
      return verdict.kind
    }
  }
}

/** The satisfied-wait shape settleReadinessWait and the background hand-over consume. */
export function carriedLaunchWait(handle: string): {
  handle: string
  condition: 'tui-idle'
  satisfied: true
  status: 'running'
  exitCode: null
} {
  return { handle, condition: 'tui-idle', satisfied: true, status: 'running', exitCode: null }
}

/** Best-effort exit evidence for a handed-over carried launch: when the one-shot process ends,
 *  record the stopped process-turn fact so the attempt's outcome can project finished_unverified.
 *  Fire-and-forget from the settlement's carried branch — the start is already handed over, and a
 *  failure here must never reach it. `launchedAt` bounds the pane-screen receipt check: only a
 *  receipt written at or after this launch is this launch's evidence. */
export function noteCarriedExitWhenDone(args: {
  runtime: Pick<OrcaRuntimeService, 'getRuntimeId' | 'getPtyLivenessVerdict' | 'waitForTerminal' | 'readTerminal'>
  db: OrchestrationDb
  dispatchId: string
  ptyId: () => string | null
  handle?: string
  launchedAt: number
}): void {
  void (async () => {
    try {
      const resolved = args.ptyId()
      // Return early only when neither identifier is available: without a PTY id the handle
      // probes below still decide the end (the pane-screen receipt probe needs no PTY at all),
      // so a hand-over that left only the handle keeps its exit watcher.
      if (!resolved && !args.handle) return
      const deadline = Date.now() + CARRIED_EXIT_WATCH_MS
      // Confirmation for 'stale' end evidence, counted across consecutive polls: one reject is
      // also what a renderer graph retirement looks like, so only a registry that keeps missing
      // the handle decides.
      let staleStreak = 0
      while (Date.now() < deadline) {
        // The PTY verdict is enrichment, not the evidence: with no id recorded it is merely
        // unverifiable here, and the handle probes decide.
        const verdict: CarriedLaunchVerdict = resolved
          ? carriedLaunchVerdict(resolved, args.runtime.getPtyLivenessVerdict(resolved))
          : { kind: 'unverifiable', reason: 'no launch PTY was recorded' }
        // End evidence, strongest first: the pane's own process ended (the PTY verdict says
        // 'exited'), the adapter reported the CLI's end on the pane screen while the shell host
        // survives (the production one-shot case — the pane never exits, so the PTY verdict stays
        // 'live'), the exit wait settles ('exited'), or the registry keeps missing the handle.
        let ended = false
        let staleThisPoll = false
        if (verdict.kind === 'exited') {
          ended = true
        } else if (args.handle) {
          ended = await probeCarriedPaneEnd(args.runtime, args.handle, args.launchedAt)
          if (!ended && verdict.kind === 'unverifiable') {
            const fallback = await probeCarriedExit(args.runtime, args.handle, undefined)
            if (fallback === 'exited') {
              ended = true
            } else if (fallback === 'stale') {
              // The registry no longer naming the handle is end evidence only when it holds
              // across consecutive polls: a one-time reject is also what a renderer graph
              // retirement looks like (it rejects in-flight handle-named waits, and the terminal
              // returns with the reloaded graph), while the registry removes a handle only after
              // its process ended — a confirmed stale is the strongest obtainable end proof for a
              // one-shot. Losing this settle is what dropped the stopped process-turn fact (run11)
              // and stranded the attempt at `dispatched`.
              staleThisPoll = true
              staleStreak += 1
              ended = staleStreak >= CARRIED_STALE_CONFIRMATIONS
            }
          }
        } else if (verdict.kind === 'unverifiable') {
          // No handle and no verdict: nothing further can ever be observed here.
          return
        }
        // Confirmation must be consecutive: any poll that contradicts or fails to repeat the
        // stale observation — live, unknown, a settled exit — resets it.
        if (!staleThisPoll) {
          staleStreak = 0
        }
        if (ended) {
          noteWorkerStartProcessObservation({
            db: args.db,
            dispatchId: args.dispatchId,
            runtime: args.runtime,
            observation: { kind: 'exit', ptyId: () => resolved }
          })
          return
        }
        await new Promise<void>((resolve) => setTimeout(resolve, CARRIED_LAUNCH_POLL_MS))
      }
    } catch (error) {
      console.warn(
        '[orchestration] could not watch a carried worker launch for its exit',
        args.dispatchId,
        error
      )
    }
  })()
}
