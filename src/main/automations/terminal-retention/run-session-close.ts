import type { Automation } from '#shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import {
  closesPreviousRunSessions,
  decideRunSessionClose,
  nextRunSessionState,
  resolveRunSessionClose,
  runSessionLimitMs,
  type AutomationRunSessionClosedReason,
  type AutomationRunSessionState,
  type ObservedRunSession,
  type RunSessionCloseDefaults
} from '#shared/automations/history/automation-run-session'

export type RunSessionCloseDeps = {
  findAutomation: (automationId: string) => Automation | undefined
  /** The host's Settings › Automations defaults. */
  closeDefaults: () => Partial<RunSessionCloseDefaults>
  observeRunSession: (run: AutomationRun) => ObservedRunSession
  /** A run completes at its turn's end; shells it left, or the turn they wake, may still be
   *  working, so its idle close waits for them. */
  runPaneHoldsLiveWork: (run: AutomationRun) => boolean
  /** Someone has the session on screen now; its close waits until they leave. */
  viewedNow: (run: AutomationRun) => boolean
  /** Stop the run's process and close its pane (the tab too when it was the last one), or sleep a
   *  completed run's own workspace so its tab stays resumable. `observed` is what the close was
   *  decided on; a session that changed since keeps running. `beforeStop` runs last before the stop. */
  closeRunTab: (
    run: AutomationRun,
    reason: AutomationRunSessionClosedReason,
    observed: ObservedRunSession,
    beforeStop: () => Promise<void>
  ) => Promise<'closed' | 'slept' | 'pending' | false>
  /** Save the timer state, or the closed state with the terminal references cleared; a slept
   *  pane keeps its tab and pane keys. */
  recordRunSession: (
    run: AutomationRun,
    session: AutomationRunSessionState,
    closed: boolean,
    keepPane?: boolean
  ) => Promise<void>
  now: () => number
}

function sameSession(
  a: AutomationRunSessionState | undefined,
  b: AutomationRunSessionState
): boolean {
  return (
    a?.phase === b.phase &&
    a.since === b.since &&
    a.closedReason === b.closedReason &&
    a.limitMs === b.limitMs
  )
}

async function closeRunSession(
  deps: RunSessionCloseDeps,
  run: AutomationRun,
  reason: AutomationRunSessionClosedReason,
  observed: ObservedRunSession,
  state: AutomationRunSessionState
): Promise<boolean> {
  // Saved last before the kill, after the screen read: an exit that settles the run during the stop reads the timer's
  // reason, and one of the session's own during the read does not.
  const intent = { ...state, closedReason: reason }
  const saveIntent = async (): Promise<void> => {
    if (!sameSession(run.session, intent)) {
      await deps.recordRunSession(run, intent, false)
    }
  }
  // A failed or withdrawn close leaves the session running, so a later exit of its own is not this timer's.
  const withdraw = (): Promise<void> => deps.recordRunSession(run, state, false)
  const outcome = await deps
    .closeRunTab(run, reason, observed, saveIntent)
    .catch(async (error: unknown) => {
      await withdraw()
      throw error
    })
  if (outcome === 'pending') {
    return false
  }
  if (!outcome) {
    await withdraw()
    return false
  }
  await deps.recordRunSession(
    run,
    { phase: 'closed', since: deps.now(), closedReason: reason },
    true,
    outcome === 'slept'
  )
  return true
}

/** Move a live run session's timer on, and close it once its idle or waiting time ran out. */
export async function applyRunSessionTimers(
  deps: RunSessionCloseDeps,
  run: AutomationRun
): Promise<boolean> {
  const now = deps.now()
  const automation = deps.findAutomation(run.automationId)
  const policy = resolveRunSessionClose(automation?.runSessionClose, deps.closeDefaults())
  const observed = deps.observeRunSession(run)
  const next = nextRunSessionState(run.session, observed, now)
  const limitMs = runSessionLimitMs(next.phase, policy)
  // Clients show the limit the host acts on; the timer's start never moves for it.
  const state = next.phase === 'idle' || next.phase === 'waiting' ? { ...next, limitMs } : next
  const decision = decideRunSessionClose(state, policy, now, deps.viewedNow(run))
  if (decision.close && (decision.reason !== 'idle' || !deps.runPaneHoldsLiveWork(run))) {
    return closeRunSession(deps, run, decision.reason, observed, state)
  }
  if (!sameSession(run.session, state)) {
    await deps.recordRunSession(run, state, false)
  }
  return false
}

/**
 * Before a new run starts, close the sessions of the automation's earlier finished runs that are
 * idle or waiting for you, so a frequent automation never piles them up. One still working is left
 * to its own timer. A failed close is logged and never holds the new run back.
 */
export async function closePreviousRunSessions(
  deps: RunSessionCloseDeps,
  automation: Automation,
  previousRuns: readonly AutomationRun[]
): Promise<number> {
  let closed = 0
  for (const run of previousRuns) {
    const observed = deps.observeRunSession(run)
    const session = nextRunSessionState(run.session, observed, deps.now())
    // One on screen, still working or still owed its result waits for its own timer.
    if (
      !closesPreviousRunSessions(automation, session) ||
      !isFinalAutomationRunStatus(run.status) ||
      (session.phase === 'idle' && deps.runPaneHoldsLiveWork(run)) ||
      deps.viewedNow(run)
    ) {
      if (session.phase === 'interactive' && !sameSession(run.session, session)) {
        await deps.recordRunSession(run, session, false).catch((error: unknown) => {
          console.warn('[automations] could not save a run session state:', error)
        })
      }
      continue
    }
    try {
      if (await closeRunSession(deps, run, 'next_run', observed, session)) {
        closed += 1
      }
    } catch (error) {
      console.warn('[automations] could not close an earlier run session:', error)
    }
  }
  return closed
}
