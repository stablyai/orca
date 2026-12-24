import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { resolveLineageRunningSession } from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { observeWorker } from './worker-presence-report'
import type { WorkerTurnStopDispatch, WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export function reportInterruptedChatWorker(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  from: string,
  sessionId: string,
  turnId: string,
  deps: WorkerTurnStopReportDeps
) {
  const fence = `interrupted:${sessionId}:${turnId}`
  observeWorker(
    db,
    target,
    {
      presence: 'at-rest',
      fence,
      legacyStopKey: fence,
      rest: { from, reason: 'interrupted', lastOutput: undefined }
    },
    deps
  )
}

export function workerRestartChats(
  host: StructuredAgentSessionHost,
  automatic: boolean,
  cutByLastRun: ReadonlySet<string>
) {
  const {
    restartResume,
    deps: { store, journalDatabase }
  } = host
  return {
    cutByLastRun: automatic ? cutByLastRun : new Set<string>(),
    lineageRoot: (id: string) => (isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : id),
    open: (id: string) => host.revealSession(id).catch(() => null),
    lastOutput: (id: string) => host.readStatusSummary(id)?.lastAssistantMessage,
    offeredCuts: restartResume.offeredCuts,
    cutOf: restartResume.cutOf,
    stoppedTurn: automatic ? restartResume.stoppedTurn : undefined,
    releasedChat: async (root: string) => {
      const live = resolveLineageRunningSession({ getRecord: store.getConversation }, root)
      if (
        live.kind !== 'here' ||
        live.record.ownerObservation.claimStatus !== 'released' ||
        host.agentRunning(live.sessionId)
      ) {
        return
      }
      // Opening a chat queues a write. Rule out ordinary stops on the reader pool first.
      const { sessionId } = live
      const result = await journalDatabase.readers.point({
        sessionId,
        operation: { kind: 'latest-stop' }
      })
      if (
        result.kind === 'latest-stop' &&
        result.stop?.event.reason === 'host-stop' &&
        result.stop.event.turnId &&
        !host.agentRunning(sessionId)
      ) {
        return sessionId
      }
      return undefined
    }
  }
}

type SavedStop = {
  dispatchId: string
  root: string
  sessionId: string
  turnId: string
  seen: number | undefined
  remote: boolean
}

export function reportSavedInterruption(
  { db, reportDeps }: { db: OrchestrationDb; reportDeps: WorkerTurnStopReportDeps },
  stop: SavedStop
) {
  const { dispatchId, root, sessionId, turnId, seen, remote } = stop
  const presence = readWorkerPresence(db, dispatchId)
  if (
    presence?.generation !== seen ||
    (!remote && (presence?.presence === 'resting' || presence?.presence === 'gone'))
  ) {
    return
  }
  if (remote) {
    if (presence?.fence === `interrupted:${sessionId}:${turnId}`) {
      return
    }
    const attachment = db.getRemoteDispatchAttachment(dispatchId)
    if (
      attachment?.state === 'ready' &&
      attachment.terminal_handle &&
      sessionIdFromStructuredWorkerIncarnation(attachment.process_incarnation) === root
    ) {
      reportInterruptedChatWorker(
        db,
        { kind: 'remote', attachment },
        attachment.terminal_handle,
        sessionId,
        turnId,
        reportDeps
      )
    }
    return
  }
  const worker = chatWorkerDispatches(root, db).find((entry) => entry.dispatch.id === dispatchId)
  const state = db.getWorkerDispatch(dispatchId)?.state
  if (worker && (state === undefined || state === 'ready')) {
    reportInterruptedChatWorker(
      db,
      { kind: 'local', dispatch: worker.dispatch },
      worker.from,
      sessionId,
      turnId,
      reportDeps
    )
  }
}

/** Workers on this paired server that are running, not starting or being stopped. */
export function readyRemoteWorkers(db: OrchestrationDb) {
  return db.db
    .prepare(
      `SELECT dispatch_id, pane_key, process_incarnation FROM remote_dispatch_attachments
        WHERE state = 'ready' AND pane_key IS NOT NULL`
    )
    .all()
    .flatMap((row) =>
      typeof row.dispatch_id === 'string' && typeof row.pane_key === 'string'
        ? [
            {
              dispatchId: row.dispatch_id,
              paneKey: row.pane_key,
              sessionId: sessionIdFromStructuredWorkerIncarnation(
                typeof row.process_incarnation === 'string' ? row.process_incarnation : null
              )
            }
          ]
        : []
    )
}
