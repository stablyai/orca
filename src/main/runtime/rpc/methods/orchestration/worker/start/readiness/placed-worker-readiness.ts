import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { terminalExitError } from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { agentStartupBlockedMessage } from '../../../../../../terminal/wait/agent-startup-blocked-message'
import type { AgentPromptExpectedBinding } from '../../../../../../terminal/input/agent-prompt-write-options'
import { waitForWorkerAgentReady } from '../../../../../../terminal/wait/launched-agent-composer-readiness'
import { awaitSetupHandOff, watchSetupEnd, type SetupEndWatch } from './worker-setup-end-watch'
import type { createStructuredWorkerSessionForWorktree } from '../placement/worker-placement-topology'
import { persistWorkerSetupWaitOutcome, type WorkerSetupStageArgs } from './worker-setup-gate'
import { continueWorkerStartInBackground } from './awaiting-worker-start-receipt'
import { tearDownFailedWorkerStart } from './failed-worker-start-teardown'
import { isRefusedOverDraft, readHandOverHold } from './reused-terminal-person-hold'
import {
  readinessStillPending,
  workerPanePtyId,
  type WorkerReadinessWaitArgs
} from './worker-start-background-readiness'
import { agentExitedBeforeReady, markAgentExitedBeforeReady } from './worker-start-never-ready'
import {
  watchStructuredWorkerSetup,
  type StructuredWorkerSetupGate,
  type StructuredWorkerSetupWatch
} from './worker-start-structured-setup-gate'

type PlacedWorkerReadiness = {
  runtime: OrcaRuntimeService
  structuredSession: Awaited<ReturnType<typeof createStructuredWorkerSessionForWorktree>> | null
  workerChat: boolean
  /** False for an agent opened after its worktree was made, which no wait-for-setup wrapper holds. */
  inStartupTerminal: boolean
  briefOnResume?: boolean
  setupStage: WorkerSetupStageArgs
  readiness: WorkerReadinessWaitArgs
  reusedProcess?: AgentPromptExpectedBinding
  timeoutMs: number
  readinessDeadline: number
  onSetupFailed: () => void
}

/** Hands the brief over once the placed worker can take it: now when ready within the caller's
 *  budget, else from the background wait, returning the receipt that says so. */
export async function handOverWhenReady<Receipt>(
  args: PlacedWorkerReadiness & {
    launchedAt: number
    receipt: Pick<
      Parameters<typeof continueWorkerStartInBackground>[0],
      'runId' | 'taskId' | 'launch' | 'mode' | 'warning'
    >
    handOver: (deliveryDeadline?: number) => Promise<Receipt>
    bindTerminal: () => void
    onHandedOver: (outcome: unknown) => void
    fail: (error: unknown, failedStage?: string) => Promise<unknown>
  }
): Promise<Receipt | WorkerStartReceipt> {
  const { setupStage } = args
  const setupEnd = watchLaunchSetupEnd(args)
  // A structured worker's one Setup wait: the background wait takes it over if the budget ends first.
  const setupWatch = args.structuredSession
    ? watchStructuredWorkerSetup({
        workspaceCreation: args.runtime.parts.workspaceCreation,
        setup: setupStage.setup,
        effects: setupStage.effects
      })
    : null
  let pending: Awaited<ReturnType<typeof awaitPlacedWorkerReadiness>>
  try {
    pending = await awaitPlacedWorkerReadiness(args, setupWatch, setupEnd)
  } catch (error) {
    setupEnd?.dispose()
    setupWatch?.dispose()
    throw error
  }
  if (!pending) {
    const hold = await readHandOverHold({
      runtime: args.runtime,
      terminalHandle: setupStage.terminalHandle,
      readiness: args.readiness,
      reusedProcess: args.reusedProcess
    })
    pending = hold && { blockedReason: hold }
  }
  // A resume already has its pointer. A timeout leaves delivery unconfirmed, never waiting to paste.
  if (!pending || (args.briefOnResume && !pending.blockedReason)) {
    setupEnd?.dispose()
    setupWatch?.dispose()
    try {
      return await args.handOver()
    } catch (error) {
      if (!isRefusedOverDraft(args.reusedProcess, error)) {
        throw error
      }
      pending = { blockedReason: 'agent-unexpected-composer-text' }
    }
  }
  return continueWorkerStartInBackground({
    ...args.receipt,
    runtime: args.runtime,
    db: setupStage.db,
    dispatchId: setupStage.dispatchId,
    terminalHandle: setupStage.terminalHandle,
    readiness: args.readiness,
    reusedProcess: args.reusedProcess,
    setup: setupStage.setup,
    effects: setupStage.effects,
    timeoutMs: args.timeoutMs,
    launchedAt: args.launchedAt,
    setupEnd,
    blockedReason: pending.blockedReason,
    ...(setupWatch ? { waitForStructuredSetup: waitInBackground(args, setupWatch) } : {}),
    handOver: async (ready) => {
      const handedOver = (async () => {
        if (ready) {
          await settleReadinessWait(args, ready)
        }
        // A fresh budget; a structured agent only starts now, under its host's own startup ceiling.
        return args.handOver(Date.now() + args.timeoutMs)
      })()
      args.onHandedOver(
        await handedOver.catch((error: unknown) => {
          if (isRefusedOverDraft(args.reusedProcess, error)) {
            throw error
          }
          return args.fail(error)
        })
      )
    },
    bindTerminal: args.bindTerminal,
    fail: async (error, failedStage) => {
      await args.fail(error, failedStage)
    }
  })
}

/** A launch held behind a wait-for-setup Setup, watched from now so the line its wrapper prints when
 *  Setup ends is seen however much the agent prints after it. */
function watchLaunchSetupEnd(args: PlacedWorkerReadiness): SetupEndWatch | null {
  const { setup, terminalHandle } = args.setupStage
  if (
    args.structuredSession ||
    args.workerChat ||
    !args.inStartupTerminal ||
    setup.startupPolicy !== 'wait-for-setup' ||
    setup.state !== 'running'
  ) {
    return null
  }
  const ptyId = workerPanePtyId(args.runtime, terminalHandle, args.readiness)
  return ptyId ? watchSetupEnd(args.runtime.parts.output, ptyId) : null
}

/** Waits, within the caller's budget, for the placed worker to take its brief. Null: it can now. Else
 *  its agent is not ready in a way waiting on can fix; a real failure throws. */
async function awaitPlacedWorkerReadiness(
  args: PlacedWorkerReadiness,
  setupWatch: StructuredWorkerSetupWatch | null,
  setupEnd: SetupEndWatch | null
): Promise<ReturnType<typeof readinessStillPending>> {
  const { runtime, structuredSession, setupStage } = args
  const terminalHandle = setupStage.terminalHandle
  let wait: StructuredWorkerSetupGate | RuntimeTerminalWait | null = null
  // A reused terminal's agent was not launched by this start, so its exit is an ordinary failure.
  const launchExited = (outcome: Parameters<typeof agentExitedBeforeReady>[0]) =>
    !args.reusedProcess && agentExitedBeforeReady(outcome)
  let exited = false
  // Structured readiness comes from preamble delivery, not TUI idle; only repo wait-for-setup policy gates here.
  if (structuredSession) {
    wait = setupWatch
      ? await setupWatch.within(Math.max(0, args.readinessDeadline - Date.now()))
      : null
    // Setup still running at the budget: wait on in the background, as an agent not yet ready does.
    if (wait && !wait.satisfied && wait.status === 'timeout') {
      return {}
    }
  } else if (!args.workerChat) {
    // A chat takes its task as a queued send whatever it is doing, so nothing is waited on.
    if (setupEnd && !(await awaitPlacedSetupHandOff(args, setupEnd))) {
      return {}
    }
    try {
      const agentWait = await waitForWorkerAgentReady(runtime, terminalHandle, {
        ...args.readiness,
        timeoutMs: setupEnd ? Math.max(1, args.readinessDeadline - Date.now()) : args.timeoutMs
      })
      const pending = readinessStillPending({ wait: agentWait })
      if (pending) {
        return pending
      }
      wait = agentWait
      exited = launchExited({ wait: agentWait })
    } catch (error) {
      const pending = readinessStillPending({ error })
      if (!pending) {
        throw launchExited({ error }) ? markAgentExitedBeforeReady(error) : error
      }
      return pending
    }
  }
  if (wait) {
    try {
      await settleReadinessWait(args, wait)
    } catch (error) {
      throw exited ? markAgentExitedBeforeReady(error) : error
    }
  }
  return null
}

/** Waits, within the caller's budget, for the wrapper to hand the pane to its agent and records how
 *  Setup ended; false while Setup still runs at the budget. A failed Setup fails the start. */
async function awaitPlacedSetupHandOff(
  args: PlacedWorkerReadiness,
  setupEnd: SetupEndWatch
): Promise<boolean> {
  const budget = new AbortController()
  const timer = setTimeout(() => budget.abort(), Math.max(0, args.readinessDeadline - Date.now()))
  const { terminalHandle } = args.setupStage
  let handedOff: boolean
  try {
    handedOff = await awaitSetupHandOff(
      args.runtime,
      terminalHandle,
      args.readiness,
      setupEnd,
      budget.signal
    )
  } finally {
    clearTimeout(timer)
  }
  const end = setupEnd.ended()
  // Setup may have ended inside the budget even though its agent has not drawn yet.
  if (end) {
    persistWorkerSetupWaitOutcome({
      ...args.setupStage,
      wait: { satisfied: !end.failed, status: 'exited' }
    })
  }
  // Not handed off: the background wait takes over. No end: the pane exited; readiness reports it.
  if (!handedOff || !end) {
    return handedOff
  }
  if (end.failed) {
    args.onSetupFailed()
    throw terminalExitError('Setup failed, so its agent never started.')
  }
  return true
}

/** A reused slept agent resumes in place first, so readiness, authority and custody are its woken
 *  process's; returns the stopped process whose custody passes to the resume, and its agent. */
export async function wakeReusedSleptAgent(
  runtime: OrcaRuntimeService,
  placed: Pick<PlacedWorkerReadiness, 'structuredSession'> & { terminalHandle: string },
  workerChat: unknown,
  timeoutMs: number
): Promise<{ processIncarnation: string | null; agent: TuiAgent | null } | null> {
  if (placed.structuredSession || workerChat) {
    return null
  }
  const processIncarnation = runtime.parts.resume.sleptAgents.paneForHandle(placed.terminalHandle)
    ? runtime.parts.records.getTerminalProcessIncarnation(placed.terminalHandle)
    : null
  const wake = runtime.parts.resume.wakeSleptAgentHandle(placed.terminalHandle, { timeoutMs })
  if (!wake) {
    return null
  }
  const agent = runtime.parts.resume.sleptAgentWakes.agentOf(placed.terminalHandle)
  await wake
  return { processIncarnation, agent }
}

/** Records the wait's Setup outcome; one that left the worker unready fails the start. */
async function settleReadinessWait(
  args: PlacedWorkerReadiness,
  wait: StructuredWorkerSetupGate | RuntimeTerminalWait
): Promise<void> {
  const { runtime, structuredSession, setupStage } = args
  persistWorkerSetupWaitOutcome({ ...setupStage, wait })
  if (wait.satisfied) {
    return
  }
  const unobserved = 'reason' in wait && wait.status === 'unobserved'
  if (setupStage.setup.state === 'failed' || unobserved) {
    args.onSetupFailed()
  }
  throw terminalExitError(
    wait.blockedReason
      ? await agentStartupBlockedMessage(
          runtime.parts.queries,
          setupStage.terminalHandle,
          wait.blockedReason
        )
      : unobserved
        ? `Orca lost sight of Setup (${wait.reason}), so it never sent the brief; Setup may still be running.`
        : structuredSession
          ? (wait.exitCode ?? 0) > 0
            ? `Setup failed (exit ${wait.exitCode}) before the structured worker started.`
            : `Setup did not finish before the structured worker started (${wait.status}).`
          : `Agent did not become ready (${wait.status}).`,
    'exitCause' in wait ? wait.exitCause : undefined
  )
}

/** The background wait on a structured worker's Setup; a stop during it releases the session. */
function waitInBackground(args: PlacedWorkerReadiness, setupWatch: StructuredWorkerSetupWatch) {
  const { runtime, structuredSession, setupStage } = args
  return async (signal: AbortSignal, timeoutMs: number) => {
    try {
      return await setupWatch.within(timeoutMs, signal)
    } catch (error) {
      if (signal.aborted) {
        await tearDownFailedWorkerStart({
          runtime,
          structuredSession,
          dispatchId: setupStage.dispatchId,
          error
        })
      }
      throw error
    } finally {
      setupWatch.dispose()
    }
  }
}
