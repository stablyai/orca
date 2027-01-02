import { setTimeout as delay } from 'node:timers/promises'
import { awakeNow } from '../../power/awake-clock'
import { createAutomationOutputSnapshotBuffer } from '../launch/automation-launch'
import type {
  AutomationRunCompletionObservation,
  AutomationRunTerminalObserver
} from './run-completion-watcher'
import {
  AUTOMATION_RUN_SIGNED_OUT_CODE,
  type AutomationRunOutputSnapshot
} from '#shared/automations/history/automation-run'
import {
  AUTOMATION_RUN_FAILURE_COPY,
  automationRunFailure,
  type AutomationRunExtraFailureCode
} from '#shared/automations/history/automation-run-failure-copy'
import type { RuntimeTerminalWaitBlockedReason } from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  judgeHeldRunTurn,
  judgeIdleRun,
  captureRunAgentTurn,
  failedTurnContinuedFrom,
  judgeRunExit,
  watchShellReturn,
  type RunAgentReply,
  type AutomationRunAgentEvidence,
  type JudgedRun,
  type ShellReturnWatch,
  type IdleRunVerdict
} from './automation-run-agent-evidence'
import { readProvenTerminalExit } from '../../runtime/terminal/wait/terminal-wait-results'

const TERMINAL_SNAPSHOT_LIMIT = 2_000

const AGENT_EVIDENCE_POLL_INTERVAL_MS = 1_000
const AGENT_START_POLL_INTERVAL_MS = 250
/** Stay below the runtime's 2s fallback to avoid starting a foreground-process poll. */
const AGENT_START_PROBE_TIMEOUT_MS = 250
/** Allow prompt submission delays and SSH startup before declaring the agent unstarted. */
const AGENT_START_DEADLINE_MS = 2 * 60 * 1000
/** How long the agent's own `done` must stand before it settles a run whose screen never reads
 *  idle (a lost stream or an unknown idle screen, #34064); past any blocked verdict a screen gives.
 *  Also how long a shell must stand in for the agent, which outlasts a relaunch or a prompt's own commands. */
const HELD_DONE_SETTLE_MS = 30_000
/** Bound re-arming per observation, in awake time; startup reconciliation can attach again. */
const OBSERVE_DEADLINE_MS = 6 * 60 * 60 * 1000

export type AutomationRunTerminalHost = {
  parts: {
    records: { getTerminalHandleForPaneKey(paneKey: string): string | null }
    input: {
      waitForTerminal(
        handle: string,
        options?: { condition?: 'tui-idle'; timeoutMs?: number; signal?: AbortSignal }
      ): Promise<{ satisfied: boolean; blockedReason?: string }>
    }
    queries: {
      readTerminal(handle: string, opts?: { limit?: number }): Promise<{ tail: string[] }>
    }
    window: {
      /** False only once no window graph can hold the run's terminal; a reloading graph still can. */
      canOpenRunTerminals(): boolean
    }
  }
}

async function readTail(runtime: AutomationRunTerminalHost, handle: string): Promise<string[]> {
  try {
    return (await runtime.parts.queries.readTerminal(handle, { limit: TERMINAL_SNAPSHOT_LIMIT }))
      .tail
  } catch {
    return []
  }
}

function snapshotOf(tail: readonly string[]): AutomationRunOutputSnapshot | null {
  const snapshotBuffer = createAutomationOutputSnapshotBuffer()
  snapshotBuffer.append(tail.join('\n'))
  return snapshotBuffer.snapshot()
}

/** A finished run keeps what the agent answered; the screen is the fallback for agents without hooks. */
function completedSnapshot(
  tail: readonly string[],
  reply: RunAgentReply | null
): AutomationRunOutputSnapshot | null {
  const snapshot = snapshotOf(reply ? [reply.text] : tail)
  return snapshot && reply?.truncated ? { ...snapshot, truncated: true } : snapshot
}

async function judgeIdleTail(
  tail: readonly string[],
  judged: JudgedRun,
  runStartedAt: number
): Promise<AutomationRunCompletionObservation | null> {
  const verdict: IdleRunVerdict = judged.turn()?.interrupted
    ? { kind: 'failed', ...automationRunFailure('agentInterrupted') }
    : judgeIdleRun(judged.evidence, judged.run, tail, runStartedAt, Date.now())
  return verdict.kind === 'wait' ? null : observationOf(verdict, tail, judged)
}

function observationOf(
  verdict: Exclude<IdleRunVerdict, { kind: 'wait' }>,
  tail: readonly string[],
  judged: JudgedRun | null
): AutomationRunCompletionObservation {
  const turn = judged?.turn()
  if (verdict.kind === 'completed' || turn?.failure || turn?.needsSignIn) {
    const outputSnapshot = completedSnapshot(tail, turn?.reply ?? null)
    if (turn?.needsSignIn) {
      return {
        ...blockedObservation('agent-sign-in-prompt', outputSnapshot),
        errorCode: AUTOMATION_RUN_SIGNED_OUT_CODE
      }
    }
    return turn?.failure
      ? { status: 'dispatch_failed', outputSnapshot, ...turn.failure }
      : { status: 'completed', outputSnapshot, error: null }
  }
  const { kind: _kind, ...failure } = verdict
  return { status: 'dispatch_failed', outputSnapshot: snapshotOf(tail), ...failure }
}

/** Rejudge unchanged idle output: an idle shell may never emit another idle edge. */
async function settleIdlePane(
  runtime: AutomationRunTerminalHost,
  handle: string,
  judged: JudgedRun,
  shellReturn: ShellReturnWatch,
  runStartedAt: number,
  signal: AbortSignal,
  deadlineAt: number
): Promise<AutomationRunCompletionObservation | null> {
  const idleTail = (await readTail(runtime, handle)).join('\n')
  while (awakeNow() < deadlineAt) {
    const tail = await readTail(runtime, handle)
    if (tail.join('\n') !== idleTail) {
      return null
    }
    const observation = await judgeIdleTail(tail, judged, runStartedAt)
    // A silent pane reads as completed, but a failed start is silent too.
    const unproven = observation?.status === 'completed' && !judged.turn()
    if (observation && !(unproven && (await shellReturn.looksFailed()))) {
      return observation
    }
    const returned = await shellReturn.settle()
    if (returned) {
      return observationOf(returned, tail, judged)
    }
    await sleep(AGENT_EVIDENCE_POLL_INTERVAL_MS, signal)
  }
  return null
}

const isTerminalWaitTimeout = (error: unknown): boolean =>
  error instanceof Error && error.message === 'timeout'

const isGraphUnavailable = (error: unknown): boolean =>
  error instanceof Error && error.message === 'runtime_unavailable'

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal })
  } catch {
    throw new Error('request_aborted')
  }
}

/** Reuse runtime idle detection across sticky status, pane titles and ready shell prompts. */
async function isTuiIdleSatisfiedNow(
  runtime: AutomationRunTerminalHost,
  handle: string,
  signal: AbortSignal
): Promise<boolean> {
  try {
    const wait = await runtime.parts.input.waitForTerminal(handle, {
      condition: 'tui-idle',
      timeoutMs: AGENT_START_PROBE_TIMEOUT_MS,
      signal
    })
    return wait.satisfied
  } catch (error) {
    if (isTerminalWaitTimeout(error)) {
      return false
    }
    throw error
  }
}

async function waitForAgentStart(
  runtime: AutomationRunTerminalHost,
  handle: string,
  signal: AbortSignal,
  deadlineAt: number
): Promise<boolean> {
  while (awakeNow() < deadlineAt) {
    await sleep(AGENT_START_POLL_INTERVAL_MS, signal)
    if (!(await isTuiIdleSatisfiedNow(runtime, handle, signal))) {
      return true
    }
  }
  return false
}

export const AGENT_HOOKS_REVIEW_BLOCKED_ERROR = AUTOMATION_RUN_FAILURE_COPY.hooksReviewBlocked

const BLOCKED_REASON_CODES: ReadonlyMap<string, AutomationRunExtraFailureCode> = new Map(
  Object.entries({
    'codex-trust-workspace': 'agentBlockedTrust',
    'agent-trust-workspace': 'agentBlockedTrust',
    'codex-update-prompt': 'agentBlockedUpdate',
    'agent-update-prompt': 'agentBlockedUpdate',
    'codex-cwd-prompt': 'agentBlockedFolder',
    'agent-cwd-prompt': 'agentBlockedFolder',
    'codex-model-migration-prompt': 'agentBlockedModel',
    'codex-hooks-review-prompt': 'agentBlockedHooks',
    'codex-interactive-prompt': 'agentBlockedInteractive',
    'agent-interactive-prompt': 'agentBlockedInteractive',
    'agent-approval-prompt': 'agentBlockedApproval',
    'agent-sign-in-prompt': 'agentBlockedSignIn',
    'agent-startup-menu-prompt': 'agentBlockedStartupMenu',
    'agent-unexpected-composer-text': 'agentBlockedComposerText'
  } satisfies Record<
    Exclude<RuntimeTerminalWaitBlockedReason, 'agent-hooks-review-prompt'>,
    AutomationRunExtraFailureCode
  >)
)

function blockedObservation(
  blockedReason: string,
  outputSnapshot: AutomationRunOutputSnapshot | null
): AutomationRunCompletionObservation {
  const errorCode = BLOCKED_REASON_CODES.get(blockedReason)
  return {
    blockedReason,
    status: 'dispatch_failed',
    outputSnapshot,
    ...(blockedReason === 'agent-hooks-review-prompt'
      ? automationRunFailure('hooksReviewBlocked')
      : {
          error: `Automation agent is blocked: ${blockedReason}.`,
          ...(errorCode ? { errorCode } : {})
        })
  }
}

async function buildObservation(
  runtime: AutomationRunTerminalHost,
  handle: string,
  wait: { satisfied: boolean; blockedReason?: string }
): Promise<AutomationRunCompletionObservation> {
  const outputSnapshot = snapshotOf(await readTail(runtime, handle))
  if (wait.satisfied) {
    return { status: 'completed', outputSnapshot, error: null }
  }
  return wait.blockedReason
    ? blockedObservation(wait.blockedReason, outputSnapshot)
    : { status: 'dispatch_failed', outputSnapshot, ...automationRunFailure('agentNoCompletion') }
}

export function createRuntimeAutomationRunTerminalObserver(
  runtime: AutomationRunTerminalHost,
  /** Agent evidence discounts prior-run idleness; without it, require a busy-to-idle transition. */
  evidence?: AutomationRunAgentEvidence,
  onBlocked?: AutomationRunTerminalObserver['onBlocked']
): AutomationRunTerminalObserver {
  return {
    onBlocked,
    resolveRunTerminal: (run) =>
      run.terminalPaneKey
        ? runtime.parts.records.getTerminalHandleForPaneKey(run.terminalPaneKey)
        : null,
    observeCompletion: async (handle, { signal, run }) => {
      const watchedSince = awakeNow()
      // Wall clock: compared with the times of agent status reports.
      const runStartedAt = run?.startedAt ?? run?.dispatchedAt ?? Date.now()
      if (!evidence || !run?.terminalPaneKey) {
        return await observeTerminalRun(runtime, handle, signal, null, watchedSince, runStartedAt)
      }
      let terminal = handle
      let watched = run
      let agentStartedAt = runStartedAt
      for (;;) {
        const judged = captureRunAgentTurn(evidence, watched, agentStartedAt)
        try {
          const watch = observeTerminalRun(
            runtime,
            terminal,
            signal,
            judged,
            watchedSince,
            agentStartedAt
          )
          // An account switch replaces the terminal, which can also end the watch with an error.
          await watch.catch(() => null)
          const continuedFrom = await failedTurnContinuedFrom(judged, signal)
          if (continuedFrom === null) {
            return await watch
          }
          terminal =
            runtime.parts.records.getTerminalHandleForPaneKey(run.terminalPaneKey) ?? terminal
          watched = { ...run, dispatchedAt: continuedFrom + 1 }
          agentStartedAt = Date.now()
        } finally {
          judged.stop()
        }
      }
    }
  }
}

async function observeTerminalRun(
  runtime: AutomationRunTerminalHost,
  handle: string,
  signal: AbortSignal,
  judged: JudgedRun | null,
  watchedSince: number,
  runStartedAt: number
): Promise<AutomationRunCompletionObservation> {
  // Without agent evidence, require a busy edge to exclude a previous run's idle state.
  if (!judged && (await isTuiIdleSatisfiedNow(runtime, handle, signal))) {
    const started = await waitForAgentStart(
      runtime,
      handle,
      signal,
      watchedSince + AGENT_START_DEADLINE_MS
    )
    if (!started) {
      return {
        status: 'dispatch_failed',
        outputSnapshot: snapshotOf(await readTail(runtime, handle)),
        ...automationRunFailure('agentNeverStarted')
      }
    }
  }
  const deadlineAt = watchedSince + OBSERVE_DEADLINE_MS
  const shellReturn = judged && watchShellReturn(judged, handle, HELD_DONE_SETTLE_MS)
  while (awakeNow() < deadlineAt) {
    try {
      const wait = await runtime.parts.input.waitForTerminal(handle, {
        condition: 'tui-idle',
        signal,
        ...(judged ? { timeoutMs: HELD_DONE_SETTLE_MS } : {})
      })
      if (!judged || !shellReturn || !wait.satisfied) {
        return await buildObservation(runtime, handle, wait)
      }
      const observation = await settleIdlePane(
        runtime,
        handle,
        judged,
        shellReturn,
        runStartedAt,
        signal,
        deadlineAt
      )
      if (observation) {
        return observation
      }
    } catch (error) {
      const exit = signal.aborted ? null : readProvenTerminalExit(error)
      if (exit) {
        return observationOf(judgeRunExit(exit, judged), await readTail(runtime, handle), judged)
      }
      // A window reload unpublishes the graph for a moment; the run's terminal survives it.
      if (
        !signal.aborted &&
        isGraphUnavailable(error) &&
        runtime.parts.window.canOpenRunTerminals()
      ) {
        await sleep(AGENT_EVIDENCE_POLL_INTERVAL_MS, signal)
        continue
      }
      // Individual wait timeouts do not prove the agent stopped working.
      if (signal.aborted || !isTerminalWaitTimeout(error)) {
        throw error
      }
      const held = judged
        ? judgeHeldRunTurn(
            judged.evidence,
            judged.run,
            runStartedAt,
            Date.now(),
            HELD_DONE_SETTLE_MS
          )
        : null
      const settled = held ?? (await shellReturn?.settle())
      if (settled) {
        return observationOf(settled, await readTail(runtime, handle), judged)
      }
    }
  }
  return {
    status: 'dispatch_failed',
    outputSnapshot: snapshotOf(await readTail(runtime, handle)),
    ...automationRunFailure('watchTimedOut')
  }
}
