// A chat that ended (closed, its workspace removed, or deleted) holds no more work: its open Dispatches
// end as its worker's exit would end them and its Runs lose their coordinator, in one write. The end
// stays readable in the chat store, so a pass over saved rows settles whatever a lost hint or crash left.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  lineageLiveSession,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { publishRetiredRuns } from '../../db/runs/retired-coordinator-runs'
import {
  nextWorkerPresence,
  readWorkerPresence,
  writeWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { structuredSessionMailReach } from '../../mailbox/routing/structured-session-mail-address'
import { resolveStructuredWorkerIdentity } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { bounceUnreadWorkerMail } from '../reports/unread-worker-mail-bounce'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import { reconsiderWorkerRest, storedReport } from '../turn-stops/worker-presence-report'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { chatDeletedHere } from './chat-assignee'
import { armPendingGoneReportRetry, isWorkerStopRequested } from './worker-exit-observation'

export type ChatEnd = 'closed' | 'workspace-gone' | 'deleted'

const ENDED: Record<ChatEnd, { error: string; cause: string }> = {
  closed: { error: "The worker's chat was closed in Orca", cause: 'it was closed in Orca' },
  deleted: { error: "The worker's chat was deleted in Orca", cause: 'its chat was deleted' },
  'workspace-gone': {
    error: "The worker's workspace was removed from Orca",
    cause: 'its workspace was removed'
  }
}

/** How a chat this host owns ended; undefined while it may still read, or its host can't say. */
export function chatEnd(
  sessionId: string,
  db: OrchestrationDb,
  store: AgentSessionRecordReader,
  isBotHome: (workspaceId: string) => boolean
): ChatEnd | undefined {
  const record = store.getRecord(sessionId)
  if (!record) {
    return chatDeletedHere(sessionId) ? 'deleted' : undefined
  }
  // A bot's chats run for the bot, and its own handover moves their Runs Home.
  if (isBotHome(record.location.workspaceId)) {
    return undefined
  }
  const reach = structuredSessionMailReach(store, record, db)
  if (reach.kind !== 'ended' || reach.reason === 'worker-identity-lost') {
    return undefined
  }
  // A hidden chat whose agent still runs or starts has not ended yet; its exit is a later hint.
  const live = lineageLiveSession(store, sessionId)?.sessionId ?? sessionId
  const host = getStructuredAgentSessionHost()
  return reach.reason === 'closed' && (host?.agentRunning(live) || host?.reads.agentStarting(live))
    ? undefined
    : reach.reason
}

/** Ends the chat's open Dispatches and unbinds its Runs in one write; reports and wakes follow the commit. */
export function vacateEndedChat(
  db: OrchestrationDb,
  runtimeId: string,
  sessionId: string,
  end: ChatEnd,
  deps: WorkerTurnStopReportDeps
): void {
  const { error, cause } = ENDED[end]
  const ended: string[] = []
  const retired = runLifecycleWriteTransaction(db.db, 'vacate_ended_chat', () => {
    for (const { dispatch, from } of chatWorkerDispatches(sessionId, db)) {
      const worker = db.getWorkerDispatch(dispatch.id)
      if (
        db.getFederatedDispatch(dispatch.id) ||
        worker?.state === 'starting' ||
        worker?.state === 'start_unknown' ||
        (worker?.state === 'stopping' && worker.runtime_epoch === runtimeId)
      ) {
        continue
      }
      const settled = settleDispatch(db, runtimeId, dispatch.id, end)
      ended.push(dispatch.id)
      // A stop the coordinator asked for is no news.
      if (!isWorkerStopRequested(worker?.state)) {
        const row = nextWorkerPresence(readWorkerPresence(db, dispatch.id), {
          presence: 'gone',
          fence: `ended:${sessionId}`,
          report: storedReport(
            {
              from,
              reason: 'lost',
              cause,
              lastOutput: undefined,
              settled: settled === 'failed' || settled === 'circuit_broken' ? settled : undefined
            },
            { legacyStopKey: 'gone' }
          )
        })
        if (row.changed) {
          writeWorkerPresence(db, dispatch.id, row)
        }
      }
    }
    return isOrcaSessionId(sessionId)
      ? db.unbindOtherRunsForCoordinator(
          { orcaSessionId: sessionId, paneKey: null, terminalHandle: null },
          '',
          (run) => !db.getPeerRun(run.id)
        )
      : []
  })
  publishRetiredRuns(db, retired)
  for (const id of ended) {
    try {
      if (end !== 'workspace-gone') {
        bounceUnreadWorkerMail(db, id, error, deps.notify, 'ended')
      }
      reconsiderWorkerRest(db, id, deps)
    } finally {
      armPendingGoneReportRetry(db, id, deps)
    }
  }
}

/** Only a removed workspace may leave its agent running: abandon keeps the worker's process. */
function settleDispatch(db: OrchestrationDb, runtimeId: string, id: string, end: ChatEnd) {
  if (end === 'workspace-gone') {
    db.abandonWorkerDispatch(id, runtimeId, 'its workspace removal')
    return db.getDispatchContextById(id)?.status
  }
  const exited = { workerProcessExited: true, terminationReason: 'operator_close' }
  return db.failDispatch(id, ENDED[end].error, exited)?.status
}

const PAGE = 200
/** Every local chat that holds a role, by id only: Run coordinators and open Dispatch assignees. */
const HOLDERS = [
  `SELECT rowid AS cursor, coordinator_orca_session_id AS session, NULL AS handle FROM runs
    WHERE legacy = 0 AND coordinator_orca_session_id IS NOT NULL AND rowid > ? ORDER BY rowid LIMIT ${PAGE}`,
  `SELECT rowid AS cursor, assignee_orca_session_id AS session, assignee_handle AS handle
    FROM dispatch_contexts WHERE status IN ('pending', 'dispatched') AND rowid > ?
    ORDER BY rowid LIMIT ${PAGE}`
]

type Holder = { cursor: number; session: string | null; handle: string | null }

function* roleHolders(db: OrchestrationDb): Generator<string> {
  for (const sql of HOLDERS) {
    const statement = db.db.prepare(sql)
    let cursor = 0
    for (;;) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection above names these columns.
      const rows = statement.all(cursor) as Holder[]
      for (const row of rows) {
        const session =
          row.session ??
          (row.handle &&
            (parseOrcaSessionAddress(row.handle) ??
              resolveStructuredWorkerIdentity(row.handle, db)?.sessionId))
        if (session) {
          yield session
        }
      }
      if (rows.length < PAGE) {
        break
      }
      cursor = rows.at(-1)?.cursor ?? cursor
    }
  }
}

/** Settles every ended chat that still holds a role, or only those `only` names. */
export function settleEndedChats(
  db: OrchestrationDb,
  runtimeId: string,
  deps: WorkerTurnStopReportDeps,
  isBotHome: (workspaceId: string) => boolean,
  only?: readonly string[]
): void {
  const store = readAgentSessionRecordStore()
  if (!store || getStructuredAgentSessionHost()?.deps.store.readOnly !== false) {
    return
  }
  const seen = new Set<string>()
  try {
    for (const sessionId of only ?? roleHolders(db)) {
      if (seen.has(sessionId)) {
        continue
      }
      seen.add(sessionId)
      try {
        const end = chatEnd(sessionId, db, store, isBotHome)
        if (end) {
          vacateEndedChat(db, runtimeId, sessionId, end, deps)
        }
      } catch (error) {
        console.warn('[orchestration] an ended chat was not settled', sessionId, error)
      }
    }
  } catch (error) {
    console.warn('[orchestration] ended chats were not settled', error)
  }
}
