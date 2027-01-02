import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import { openDispatchIds } from '../turn-stops/restart-worker-stop-report'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { cloudWorkerOf } from './cloud-worker'
import { reportCloudWorkerTurn } from './cloud-worker-settlement'

/** The turn a chat finished last; null while a newer one runs, or was cut or failed. */
async function lastFinishedTurn(sessionId: string): Promise<string | null> {
  const reads = await getStructuredAgentSessionHost()?.journalReads(sessionId)
  let last: string | null = null
  await reads?.visitItems({ kinds: ['turn'] }, (_id, _sequence, body) => {
    if (body.kind === 'turn') {
      last = body.state === 'completed' && body.outcome === 'success' ? body.turnId : null
    }
  })
  return last
}

/** Reports cloud workers whose turn ended just before Orca quit: only Orca can settle them, and an
 *  unsettled one would hold its chat's slot for good. A turn already reported is not reported again. */
export async function reportCloudWorkersAcrossRestart(
  db: OrchestrationDb,
  deps: WorkerTurnStopReportDeps
): Promise<void> {
  for (const id of openDispatchIds(db)) {
    const cloud = cloudWorkerOf(db, id)
    const sessionId = cloud && db.dispatches.getDispatchContextById(id)?.assignee_orca_session_id
    const worker = sessionId
      ? chatWorkerDispatches(sessionId, db).find(({ dispatch }) => dispatch.id === id)
      : undefined
    if (!cloud || !sessionId || !worker) {
      continue
    }
    try {
      const turnId = await lastFinishedTurn(sessionId)
      const status = () => getStructuredAgentSessionHost()?.readStatusSummary(sessionId)
      const idle = (): boolean => status()?.status !== 'working'
      if (turnId && idle()) {
        const ended = {
          ...worker,
          cloud,
          sessionId,
          turnId,
          facts: { lastOutput: status()?.lastAssistantMessage }
        }
        await reportCloudWorkerTurn(db, ended, idle, deps)
      }
    } catch (error) {
      console.warn('[orchestration] could not settle a cloud worker after a restart', id, error)
    }
  }
}
