import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import type { JournalRequestFailureSnapshot } from '../../../../native-chat/agent-session-journal/journal-sql-request-failure-read'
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

function quotaAssignment(db: OrchestrationDb, id: string) {
  const local = db.getDispatchContextById(id)
  const remote = local ? undefined : db.getRemoteDispatchAttachment(id)
  if (local ? !['pending', 'dispatched'].includes(local.status) : remote?.state !== 'ready') {
    return null
  }
  const owner = db.getWorkerTerminalResourceByOwner(id)
  const dispatchAt = parseDispatchUtcMs(
    local?.dispatched_at ?? local?.created_at ?? remote?.created_at ?? null
  )
  // A newly bound resource is created with the assignment. An inherited resource's creation
  // predates the transfer, so a turn on it needs its own dispatch-bearing opener.
  const boundAt =
    owner?.origin_dispatch_id === id
      ? parseDispatchUtcMs(owner.created_at)
      : local && !db.getWorkerDispatch(id)
        ? dispatchAt
        : Number.NaN
  return {
    generation: local?.consumer_generation ?? remote?.consumer_generation,
    at: Math.max(dispatchAt, boundAt)
  }
}

/** A committed failure can outlive the host that would have observed it. */
export async function replayChatWorkerQuotaStop(
  db: OrchestrationDb,
  deps: WorkerTurnStopReportDeps,
  dispatchId: string,
  root: string,
  seen: number | undefined
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const assignment = quotaAssignment(db, dispatchId)
  const location = structuredWorkerSession({ sessionId: root })
  if (!host || !assignment || location.kind !== 'here' || db.isWorkerStopRequested(dispatchId)) {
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
      quotaAssignment(db, dispatchId)?.generation === assignment.generation &&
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
        const snapshot: JournalRequestFailureSnapshot = await reads.requestFailure(
          'turn',
          request.id
        )
        if (!snapshot.quotaStop) {
          return null
        }
        const turn = readAgentJournalTurn(
          snapshot.items.find((item) => item.itemId === request.id)?.body
        )
        if (!turn) {
          return null
        }
        const openedAt = turn.requestedAt ?? turn.startedAt
        // SQLite assignment timestamps can carry only whole seconds.
        const afterAssignment = assignment.at + 1_000
        if (
          openedAt !== undefined &&
          snapshot.quotaStop.savedAt !== undefined &&
          openedAt >= afterAssignment &&
          snapshot.quotaStop.savedAt >= afterAssignment
        ) {
          return snapshot
        }
        const opener = turn.userItemId ? (await reads.item(turn.userItemId))?.body : undefined
        return opener?.kind === 'message' &&
          opener.role === 'user' &&
          opener.from?.orchestration?.dispatchId === dispatchId
          ? snapshot
          : null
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
