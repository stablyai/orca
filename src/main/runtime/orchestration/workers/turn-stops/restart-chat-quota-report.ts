import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  hasRelayedWorkerReport,
  readWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { structuredWorkerSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { chatWorkerRequestFence, escalateChatWorkerError } from './chat-worker-error-escalation'
import { chatWorkerErrorEscalationId } from './chat-worker-error-words'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** A committed failure can outlive the host that would have observed it. */
export async function replayChatWorkerQuotaStop(
  db: OrchestrationDb,
  deps: WorkerTurnStopReportDeps,
  dispatchId: string,
  root: string,
  seen: number | undefined
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const location = structuredWorkerSession({ sessionId: root })
  if (!host || location.kind !== 'here' || db.isWorkerStopRequested(dispatchId)) {
    return
  }
  const { sessionId } = location
  const { journal } = await host.conversation(sessionId)
  const cut = await journal.readInOrder((reads) => reads.usageLimitCut())
  if (!cut) {
    return
  }
  const request = { sessionId, id: cut.turnItemId, kind: 'turn' as const }
  const fence = chatWorkerRequestFence(request)
  const reportId = chatWorkerErrorEscalationId(dispatchId, request)
  const stillOwed = () => {
    const presence = readWorkerPresence(db, dispatchId)
    const current = structuredWorkerSession({ sessionId: root })
    return (
      deps.getDb() === db &&
      getStructuredAgentSessionHost() === host &&
      current.kind === 'here' &&
      current.sessionId === sessionId &&
      presence?.generation === seen &&
      presence?.fence !== fence &&
      !db.isWorkerStopRequested(dispatchId) &&
      !db.getMessageById(reportId) &&
      !hasRelayedWorkerReport(db, dispatchId, reportId)
    )
  }
  if (!stillOwed()) {
    return
  }
  const failure: StructuredAgentSessionRequestFailure = {
    ...request,
    agent: journal.identity.agent,
    outcome: 'failure',
    read: () =>
      journal.readInOrder(async (reads) => {
        const snapshot = await reads.requestFailure('turn', request.id)
        // The scoped, committed root failure is required, just as for the live fast path.
        return 'quotaStop' in snapshot && snapshot.quotaStop ? snapshot : null
      }),
    turn: {
      superseded: new AbortController().signal,
      runIfCurrent: (run) =>
        journal.readInOrder(async (reads) => {
          if ((await reads.usageLimitCut())?.turnItemId === request.id && stillOwed()) {
            run()
          }
        })
    }
  }
  await escalateChatWorkerError(failure, deps, undefined, dispatchId)
}
