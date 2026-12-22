import {
  isFinalAutomationRunStatus,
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
  // Orca's own prompt goes in as launch input, so typed input after the run started is a person's.
  const typedByUser = typedAt !== null && typedAt > (run.dispatchedAt ?? run.startedAt ?? 0)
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

export async function recordRunSession(
  service: Pick<AutomationService, 'markDispatchResult'>,
  run: AutomationRun,
  session: AutomationRunSessionState,
  closed: boolean,
  keepPane = false
): Promise<void> {
  // A run closed before its agent reported a result ends there; its saved output stays.
  const unfinished = closed && !isFinalAutomationRunStatus(run.status)
  await service.markDispatchResult({
    runId: run.id,
    status: unfinished ? 'dispatch_failed' : run.status,
    ...(run.dispatchedAt && !unfinished ? { dispatchedAt: run.dispatchedAt } : {}),
    ...(unfinished && run.error === null
      ? automationRunFailure(
          session.closedReason === 'waiting'
            ? 'sessionClosedWaiting'
            : session.closedReason === 'idle'
              ? 'sessionClosedIdle'
              : 'sessionClosedBeforeResult'
        )
      : { error: run.error }),
    ...(closed && !keepPane ? { terminalSessionId: null, terminalPaneKey: null } : {}),
    ...(closed ? { terminalPtyId: null } : {}),
    session
  })
}
