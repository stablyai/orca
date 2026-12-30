import type { OrchestrationCompatibilityEvidence } from '../../../../../../shared/orchestration/orchestration-compatibility-evidence'
import { readWorkerResumeSession } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { paneConversation } from '../../../../orchestration/workers/restart-resume/pane-runs-conversation'
import { isTerminalHandle } from '../../../../../../shared/terminal/terminal-handle-prefix'
import type { TerminalRecordsPart } from '../../../../terminal/records/terminal-records-part'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { PaneAgentsPart } from '../../../../agent-session/status/pane-agents-part'
import {
  WORKER_RESTART_OFFERED_STAGE,
  WORKER_RESTART_RESUMED_STAGE
} from '../../../../orchestration/db/worker-dispatch/worker-restart-resume'

/**
 * The handle a worker resumed after a restart reports as. Its conversation still names the terminal
 * its brief gave it, which is gone; its own pane names the Dispatch it runs now. Null keeps `from`.
 */
export function restartResumedCallerHandle(
  runtime: {
    parts: {
      records: Pick<TerminalRecordsPart, 'getLiveTerminalPaneKey' | 'getTerminalHandleForPaneKey'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDb'>
      agents: Pick<PaneAgentsPart, 'getAgentStatusRowsForPane'>
    }
  },
  from: string,
  evidence: OrchestrationCompatibilityEvidence | undefined
): string | null {
  // Runs on every orchestration call: only a stale terminal handle is looked at further.
  if (
    !evidence?.paneKey ||
    !isTerminalHandle(from) ||
    runtime.parts.records.getLiveTerminalPaneKey(from) !== null
  ) {
    return null
  }
  const handle = runtime.parts.records.getTerminalHandleForPaneKey(evidence.paneKey)
  const paneKey = handle ? runtime.parts.records.getLiveTerminalPaneKey(handle) : null
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!handle || handle === from || !paneKey || !db) {
    return null
  }
  const dispatch = db.dispatchLookup.getActiveDispatchForIdentity(handle, paneKey)
  const stage =
    dispatch?.assignee_handle === handle &&
    db.workerDispatches.getWorkerDispatch(dispatch.id)?.stage
  const rebound =
    dispatch?.assignee_handle === handle &&
    (dispatch.consumer_generation > 1 ||
      stage === WORKER_RESTART_RESUMED_STAGE ||
      stage === WORKER_RESTART_OFFERED_STAGE)
  const session =
    dispatch &&
    readWorkerResumeSession(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id))
  // Only the worker's own conversation in that pane speaks for it, never another agent started there.
  return rebound &&
    session &&
    paneConversation(runtime.parts.agents, paneKey, session.providerSession.id) !== 'other'
    ? handle
    : null
}
