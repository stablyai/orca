import { SETUP_WAIT_GATE_MAX_MS } from '#shared/agent-launch/startup/setup-wait-output-gate'
import {
  readTerminalStartFailure,
  terminalExitError
} from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { TerminalRecordsPart } from '../../../../../../terminal/records/terminal-records-part'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  reportBlockedWorkerStart,
  reportNeverReadyWorkerStart,
  readWorkerStartScreen
} from '../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { workerAgentFallbackHandOff } from '../../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import {
  freshLaunchPtyId,
  waitForWorkerAgentReady
} from '../../../../../../terminal/wait/launched-agent-composer-readiness'
import type { AgentPromptExpectedBinding } from '../../../../../../terminal/input/agent-prompt-write-options'
import type { WorkerSetupReceipt } from '../placement/worker-placement-topology'
import { awaitSetupHandOff, type SetupEndWatch } from './worker-setup-end-watch'
import {
  deadlineText,
  readyClock,
  workerStartReadyDeadlineMs,
  type ReadyClock
} from './worker-start-ready-clock'
import {
  handOverUnlessHeld,
  readLeftOpenHold,
  readReusedTerminalPersonHold
} from './reused-terminal-person-hold'
import { watchStructuredSetup, type StructuredSetupWait } from './structured-setup-background-wait'
import { registerWorkerStartWait } from './worker-start-waits'
import { nextOutput, stillBlocked } from './worker-start-blocked-screen'
import { TUI_IDLE_QUIESCENCE_MS } from '../../../../../../terminal/wait/terminal-idle-policy'
import { WORKER_AWAITING_AGENT_STAGE } from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'

const QUIET_READ_MARGIN_MS = 500

export type WorkerReadinessWaitArgs = Omit<
  Parameters<typeof waitForWorkerAgentReady>[2],
  'timeoutMs' | 'signal'
>

/** Why the caller's readiness wait ended unready in a way waiting on can still fix: time ran out, or a
 *  screen only a person can answer is up. Null for a real failure (exit, launch error). */
export function readinessStillPending(
  outcome: { wait: RuntimeTerminalWait } | { error: unknown }
): { blockedReason?: RuntimeTerminalWaitBlockedReason } | null {
  if ('wait' in outcome) {
    return !outcome.wait.satisfied && outcome.wait.blockedReason
      ? { blockedReason: outcome.wait.blockedReason }
      : null
  }
  const { error } = outcome
  return error instanceof Error && error.message === 'timeout' && !readTerminalStartFailure(error)
    ? {}
    : null
}

/** The PTY behind a waiting worker's pane: the one its launch created, else whatever backs the handle now. */
export function workerPanePtyId(
  runtime: { parts: { records: Pick<TerminalRecordsPart, 'getTerminalPtyIdForHandle'> } },
  handle: string,
  readiness: WorkerReadinessWaitArgs
): string | null {
  return (
    (!readiness.reusesTerminal && freshLaunchPtyId(handle, readiness.creation)) ||
    runtime.parts.records.getTerminalPtyIdForHandle(handle)
  )
}

export type AwaitingWorkerStart = {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  terminalHandle: string
  readiness: WorkerReadinessWaitArgs
  /** The process a reused terminal ran when this start took it; the start waits on and types into no other. */
  reusedProcess?: AgentPromptExpectedBinding
  setup: WorkerSetupReceipt
  /** When the agent was launched; its deadline counts from here unless Setup holds it. */
  launchedAt: number
  /** A wait-for-setup launch's watch for Setup's end, kept from launch; the wait owns it from here. */
  setupEnd?: SetupEndWatch | null
  blockedReason?: RuntimeTerminalWaitBlockedReason
  /** A structured worker has no agent screen to wait on: only its wait-for-setup Setup holds the brief. */
  waitForStructuredSetup?: StructuredSetupWait
  /** Settles the start from the wait's verdict as a start ready in time does: types the brief, or
   *  fails on a Setup that did not succeed or could not be watched. Throws, with nothing typed, when
   *  a reused terminal's composer turns out to hold a draft. */
  handOver: (
    ready?: RuntimeTerminalWait | Awaited<ReturnType<StructuredSetupWait>>
  ) => Promise<void>
  /** Records the terminal as this worker's own, as a hand-over does before it types. */
  bindTerminal: () => void
  /** Fails the start as the caller's own failure would. */
  fail: (error: unknown, failedStage: string) => Promise<void>
}

/** Moves the start to its awaiting stage and watches on; the caller returns at once. */
export function awaitWorkerAgentInBackground(start: AwaitingWorkerStart): {
  readyBy: number | null
} {
  // A screen already up means the agent runs, so Setup is over.
  const setupEnd = start.blockedReason ? null : (start.setupEnd ?? null)
  if (!setupEnd) {
    start.setupEnd?.dispose()
  }
  const clock = readyClock(setupEnd, start.launchedAt)
  const { db, dispatchId } = start
  try {
    db.workerStages.recordWorkerStage({ dispatchId, stage: WORKER_AWAITING_AGENT_STAGE })
  } catch (error) {
    clock.dispose()
    throw error
  }
  registerWorkerStartWait(start.dispatchId, (signal) =>
    watch(start, signal, clock, setupEnd).catch((error: unknown) => {
      console.warn('[orchestration] waiting for a worker agent failed', start.dispatchId, error)
    })
  )
  // A launch still behind Setup has its clock start when Setup ends, so no time can be promised yet;
  // one whose Setup failed is ending now.
  const setupEnded = setupEnd?.ended()
  return { readyBy: setupEnd && (!setupEnded || setupEnded.failed) ? null : clock.readyBy() }
}

function isAwaitingAgent(db: OrchestrationDb, dispatchId: string): boolean {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  return worker?.state === 'starting' && worker.stage === WORKER_AWAITING_AGENT_STAGE
}

async function watch(
  start: AwaitingWorkerStart,
  signal: AbortSignal,
  clock: ReadyClock,
  setupEnd: SetupEndWatch | null
) {
  const { runtime, db, dispatchId, terminalHandle } = start
  const awaiting = () => isAwaitingAgent(db, dispatchId) && !signal.aborted
  if (start.waitForStructuredSetup) {
    await watchStructuredSetup(start, start.waitForStructuredSetup, signal, clock, awaiting)
    return
  }
  const ptyId = () => workerPanePtyId(runtime, terminalHandle, start.readiness)
  const reportBlocked = (reason: RuntimeTerminalWaitBlockedReason) =>
    reportBlockedWorkerStart(
      runtime,
      db,
      dispatchId,
      terminalHandle,
      reason,
      start.reusedProcess ? undefined : clock.readyBy(),
      workerAgentFallbackHandOff(runtime)
    )
  // The clock ran out, or Setup failed and no agent will start: the start ends here, unless only a
  // person's question or draft holds the reused terminal's running agent, which it then waits on.
  const expire = async (
    shown?: RuntimeTerminalWaitBlockedReason
  ): Promise<RuntimeTerminalWaitBlockedReason | undefined> => {
    if (clock.setupFailed()) {
      await start.fail(new Error('Setup failed, so its agent never started.'), 'setup_wait')
      return undefined
    }
    const hold = await readReusedTerminalPersonHold(start, shown)
    if (!hold) {
      await failNeverReady(start)
      return undefined
    }
    clock.restart()
    if (awaiting()) {
      await reportBlocked(hold)
    }
    return hold
  }
  // A carried brief can be read before the answered dialog clears from the terminal's tail.
  const carried = start.readiness.carriedPrompt
  const fetched = new AbortController()
  const unsubscribeBrief = carried?.onBriefFetched(() => fetched.abort())
  try {
    if (setupEnd) {
      try {
        await awaitSetupHandOff(
          runtime,
          terminalHandle,
          start.readiness,
          setupEnd,
          AbortSignal.any([signal, clock.expired])
        )
      } catch (error) {
        if (awaiting()) {
          await start.fail(error, 'agent_readiness')
        }
        return
      }
    }
    let blocked = start.blockedReason
    if (blocked) {
      await reportBlocked(blocked)
    }
    for (;;) {
      if (blocked && !carried?.hasFetchedBrief()) {
        const waiting = AbortSignal.any([signal, clock.expired, fetched.signal])
        // A screen only a person answers changes only when they do: each repaint gets one tail read,
        // and the full wait starts again only once that screen is gone. Armed before each check, so
        // a repaint during the check (or the report before it) is not missed. An answered screen
        // reads as gone only once the pane is quiet, so the last repaint (or one during the report
        // above) is read once more then.
        let quietReadOwed = true
        while (awaiting() && !waiting.aborted) {
          const checked = new AbortController()
          const quiet = new AbortController()
          const quietTimer = quietReadOwed
            ? setTimeout(() => quiet.abort(), TUI_IDLE_QUIESCENCE_MS + QUIET_READ_MARGIN_MS)
            : undefined
          const repaint = nextOutput(
            runtime,
            terminalHandle,
            ptyId(),
            AbortSignal.any([waiting, checked.signal, quiet.signal])
          )
          const shown: RuntimeTerminalWaitBlockedReason | null = (await readLeftOpenHold(start))
            ? blocked
            : await stillBlocked(runtime.parts.input, terminalHandle)
          const gone = !shown
          if (gone) {
            checked.abort()
          } else if (shown !== blocked) {
            blocked = shown
            // A sign-in after another screen is reported, so it can move the worker to a backup.
            if (shown === 'agent-sign-in-prompt' && awaiting()) {
              await reportBlocked(shown)
            }
          }
          await repaint
          clearTimeout(quietTimer)
          if (gone) {
            break
          }
          quietReadOwed = !quiet.signal.aborted
        }
      }
      if (!awaiting()) {
        return
      }
      if (clock.expired.aborted) {
        blocked = await expire(blocked)
        if (!blocked) {
          return
        }
        continue
      }
      let wait: RuntimeTerminalWait
      try {
        wait = await waitForWorkerAgentReady(runtime, terminalHandle, {
          ...start.readiness,
          timeoutMs: SETUP_WAIT_GATE_MAX_MS + workerStartReadyDeadlineMs(),
          signal: AbortSignal.any([signal, clock.expired])
        })
      } catch (error) {
        if (!awaiting()) {
          return
        }
        // Time ran out (a screen a person must answer resolves the wait instead); else it failed.
        if (!clock.expired.aborted && !readinessStillPending({ error })) {
          await start.fail(error, 'agent_readiness')
          return
        }
        blocked = await expire()
        if (!blocked) {
          return
        }
        continue
      }
      if (!awaiting()) {
        return
      }
      const held = wait.satisfied
        ? await handOverUnlessHeld(start, wait, awaiting)
        : wait.blockedReason
      if (!awaiting() || (wait.satisfied && !held)) {
        return
      }
      if (!held) {
        await start.fail(
          terminalExitError(`Agent did not become ready (${wait.status}).`, wait.exitCause),
          'agent_readiness'
        )
        return
      }
      // An earlier screen was reported and answered; a sign-in after it is still news.
      if (!blocked || (held === 'agent-sign-in-prompt' && held !== blocked)) {
        await reportBlocked(held)
      }
      blocked = held
    }
  } finally {
    unsubscribeBrief?.()
    clock.dispose()
  }
}

/** Ten minutes on, the start fails once with what its screen shows; the terminal stays for a look. */
async function failNeverReady(start: AwaitingWorkerStart): Promise<void> {
  const { runtime, db, dispatchId, terminalHandle } = start
  const screen = await readWorkerStartScreen(runtime.parts.queries, terminalHandle)
  if (!isAwaitingAgent(db, dispatchId)) {
    return
  }
  // The worker may have taken the brief while its final screen was being read.
  if (start.readiness.carriedPrompt?.hasFetchedBrief()) {
    await start.handOver()
    return
  }
  // The terminal stays open, so worker-release must find it as this worker's to close it.
  try {
    start.bindTerminal()
  } catch (error) {
    console.warn('[orchestration] could not bind a never-ready worker terminal', dispatchId, error)
  }
  const failed = db.workerDispatches.failWorkerStart(
    dispatchId,
    'agent_readiness',
    start.readiness.carriedPrompt
      ? `The worker didn't read its brief within ${deadlineText()}.`
      : `Its agent wasn't ready within ${deadlineText()}, so Orca never typed its brief.`
  )
  reportNeverReadyWorkerStart(db, failed, screen, (handle, type) =>
    runtime.parts.mail.notifyMessageArrived(handle, type)
  )
}
