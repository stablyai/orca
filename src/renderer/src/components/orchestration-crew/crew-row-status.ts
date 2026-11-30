import { sessionWorkerLook } from '@/lib/orchestration-session-worker-status'
import type { AgentMessageSenderView } from '../../../../shared/agent-session/view/messages/agent-message-presentation'
import type { OrchestrationCrewRow } from '../../../../shared/orchestration/orchestration-crew'
import { sessionWorkerLiveEvidence } from '../../../../shared/orchestration-session-workers'
import { crewPartyDotState, crewPartyStatus } from './crew-party-status'

export function crewRowStatus(row: OrchestrationCrewRow, view?: AgentMessageSenderView) {
  const party = { dot: view?.dot, status: row.status, taskFailed: row.task?.state === 'failed' }
  if (row.role !== 'worker') {
    return crewPartyStatus(party)
  }
  if (party.taskFailed || row.task?.state === 'completed') {
    return sessionWorkerLook({ state: party.taskFailed ? 'failed' : 'completed' }).status
  }
  const dot = crewPartyDotState(party)
  return dot === 'idle'
    ? crewPartyStatus(party)
    : sessionWorkerLook(
        sessionWorkerLiveEvidence(dot, Boolean(row.pendingQuestion || view?.workerPendingQuestion))
      ).status
}
