import {
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type {
  AutomationRunSessionState,
  ObservedRunSession
} from '../../../shared/automations/history/automation-run-session'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationService } from '../automation-service'

type RunSessionRuntime = Pick<OrcaRuntimeService, 'getAgentStatusRowsForPane' | 'terminalRunFacts'>

/** What the run's agent is doing now, and whether a person has typed into its terminal. */
export function observeRunSession(
  runtime: RunSessionRuntime,
  run: AutomationRun
): ObservedRunSession {
  const row = run.terminalPaneKey
    ? runtime
        .getAgentStatusRowsForPane(run.terminalPaneKey)
        .filter((entry) => !entry.providerSessionOnly)
        .toSorted((left, right) => right.receivedAt - left.receivedAt)[0]
    : undefined
  const typedAt = run.terminalPtyId
    ? runtime.terminalRunFacts.readLastTypedInputAt(run.terminalPtyId)
    : null
  // Orca's own prompts go in as launch input, so any typed input is a person's, even in an earlier
  // run that reused this PTY.
  const typedByUser = typedAt !== null
  if (!row) {
    // No agent report (e.g. right after a restart): a saved idle or waiting timer stands; otherwise a
    // finished run counts as idle.
    const saved = run.session?.phase === 'idle' || run.session?.phase === 'waiting'
    return {
      phase: !saved && isFinalAutomationRunStatus(run.status) ? 'idle' : null,
      since: null,
      typedByUser
    }
  }
  return {
    phase: row.state === 'working' ? 'working' : row.state === 'done' ? 'idle' : 'waiting',
    since: row.stateStartedAt,
    typedByUser
  }
}

/** Restates a run's outcome on a terminal-retention write, so the store keeps its status, dispatch
 *  time and full failure diagnosis (an omitted error clears its code and detail); a final outcome
 *  recorded since the run was read stands. */
export function keptRunOutcome(
  run: AutomationRun
): Pick<AutomationDispatchResult, 'runId' | 'status' | 'dispatchedAt' | 'error' | 'yieldsToFinal'> {
  return {
    runId: run.id,
    yieldsToFinal: true,
    status: run.status,
    ...(run.dispatchedAt ? { dispatchedAt: run.dispatchedAt } : {}),
    error: run.error
  }
}

export async function recordRunSession(
  service: Pick<AutomationService, 'markDispatchResult'>,
  run: AutomationRun,
  session: AutomationRunSessionState,
  closed: boolean,
  keepPane = false
): Promise<void> {
  // A terminal run closed before its agent reported a result ends there; its saved output stays. A
  // chat's observer reads the result from its journal, so an unfinished chat's stays the observer's.
  const unfinished = closed && !isFinalAutomationRunStatus(run.status) && run.sessionKind !== 'chat'
  await service.markDispatchResult({
    ...(unfinished
      ? {
          runId: run.id,
          yieldsToFinal: true as const,
          status: 'dispatch_failed' as const,
          ...(run.error === null
            ? automationRunFailure(
                session.closedReason === 'waiting'
                  ? 'sessionClosedWaiting'
                  : session.closedReason === 'idle'
                    ? 'sessionClosedIdle'
                    : 'sessionClosedBeforeResult'
              )
            : { error: run.error })
        }
      : keptRunOutcome(run)),
    ...(closed && !keepPane ? { terminalSessionId: null, terminalPaneKey: null } : {}),
    ...(closed ? { terminalPtyId: null } : {}),
    session
  })
}
