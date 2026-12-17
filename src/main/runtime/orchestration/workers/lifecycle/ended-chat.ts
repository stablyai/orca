// A chat that ended (closed, its workspace removed, or deleted) holds no more work: its open Dispatches
// end through its worker's exit and its Runs lose their coordinator. The end stays readable in the chat
// store, so a pass over saved rows settles whatever a lost hint or crash left.
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { retireCoordinatorChatRuns } from '../../db/runs/retired-coordinator-runs'
import { mailTakerKey } from '../../db/messages/mail-taker'
import { quietlyDroppedAsks } from '../../db/questions/readerless-run-questions'
import { structuredSessionMailReach } from '../../mailbox/routing/structured-session-mail-address'
import { offerRestoredMailOnlyToRunningAgent } from '../../mailbox/structured-pointer/restored-mail-admission'
import {
  observeStructuredWorker,
  resolveStructuredWorkerIdentity
} from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { chatDeletedHere } from './chat-assignee'
import { observeWorkerEnd, type WorkerEnd } from './worker-exit-observation'

export type ChatEnd = 'closed' | 'workspace-gone' | 'deleted'

const ENDED: Record<ChatEnd, { error: string; cause: string }> = {
  closed: { error: "The worker's chat was closed in Orca", cause: 'it was closed in Orca' },
  deleted: { error: "The worker's chat was deleted in Orca", cause: 'its chat was deleted' },
  'workspace-gone': {
    error: "The worker's workspace was removed from Orca",
    cause: 'its workspace was removed'
  }
}

/** Chats the pass must leave alone: a bot's (its handover moves their Runs Home) and those whose
 *  workspace id a pending rekey still renames. */
export type EndedChatSkips = {
  botHome: (workspaceId: string) => boolean
  renamed: (workspaceId: string) => boolean
}

/** How a chat worker's Dispatch ends with its chat. Only a removed workspace may leave its agent
 *  running, so abandon keeps the worker's process. */
export function endedChatWorkerEnd(
  db: OrchestrationDb,
  runtimeId: string,
  dispatchId: string,
  end: ChatEnd,
  fence: string,
  from: string
): WorkerEnd {
  const { error, cause } = ENDED[end]
  return {
    fence,
    from,
    error,
    options: { workerProcessExited: true, terminationReason: 'operator_close' },
    // A worker-stop in flight settles its own stop once its close returns.
    processExited: false,
    gone: { reason: 'lost', cause, lastOutput: undefined },
    ...(end === 'workspace-gone' && {
      settle: () => {
        db.abandonWorkerDispatch(dispatchId, runtimeId, 'Orca, as its workspace was removed')
        return db.getDispatchContextById(dispatchId)?.status
      }
    })
  }
}

/** How a chat this host owns ended, by the proof closing a chat's workers uses; undefined while it may
 *  still read or its host can't say. */
export function chatEnd(
  sessionId: string,
  db: OrchestrationDb,
  store: AgentSessionRecordReader,
  skip: EndedChatSkips
): ChatEnd | undefined {
  const record = store.getRecord(sessionId)
  if (!record) {
    return chatDeletedHere(sessionId) ? 'deleted' : undefined
  }
  const { workspaceId } = record.location
  if (skip.botHome(workspaceId)) {
    return undefined
  }
  const reach = structuredSessionMailReach(store, record, db)
  return reach.kind !== 'ended' ||
    reach.reason === 'worker-identity-lost' ||
    (reach.reason === 'workspace-gone' && skip.renamed(workspaceId))
    ? undefined
    : reach.reason
}

/** Ends the chat's open Dispatches through its worker's exit, then unbinds its local Runs; each write
 *  stands alone and a later pass finds what a crash between them left. The Runs' mailboxes. */
export function vacateEndedChat(
  db: OrchestrationDb,
  runtimeId: string,
  sessionId: string,
  end: ChatEnd,
  deps: WorkerTurnStopReportDeps,
  store: AgentSessionRecordReader
): string[] {
  for (const { dispatch, from } of chatWorkerDispatches(sessionId, db)) {
    const state = db.getWorkerDispatch(dispatch.id)?.state
    if (
      db.getFederatedDispatch(dispatch.id) ||
      state === 'starting' ||
      state === 'start_unknown' ||
      // A closed tab ends a chat assignee; a worker Orca started there, once its own exit is seen.
      (end === 'closed' &&
        !parseOrcaSessionAddress(from) &&
        observeStructuredWorker(
          { sessionId },
          { resolveSession: (id) => resolveLineageRunningSession(store, id) }
        ).status !== 'exited')
    ) {
      continue
    }
    const fence = `ended:${sessionId}`
    const ended = endedChatWorkerEnd(db, runtimeId, dispatch.id, end, fence, from)
    observeWorkerEnd(db, runtimeId, dispatch, ended, deps)
  }
  return retireCoordinatorChatRuns(db, sessionId, (run) => !db.getPeerRun(run.id))
}

/** One chat a hint names, or the pass reaches; never throws. The Runs' mailboxes it retired. */
export function settleEndedChat(
  db: OrchestrationDb,
  runtimeId: string,
  sessionId: string,
  deps: WorkerTurnStopReportDeps,
  skip: EndedChatSkips
): string[] {
  try {
    const store = writableChatStore()
    const end = store && chatEnd(sessionId, db, store, skip)
    return store && end ? vacateEndedChat(db, runtimeId, sessionId, end, deps, store) : []
  } catch (error) {
    console.warn('[orchestration] an ended chat was not settled', sessionId, error)
    return []
  }
}

function writableChatStore(): AgentSessionRecordReader | null {
  return getStructuredAgentSessionHost()?.deps.store.readOnly === false
    ? readAgentSessionRecordStore()
    : null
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

const NO_READER = mailTakerKey({ kind: 'dropped', why: 'no-reader' })

/** Settles every ended chat that still holds a role, one chat per macrotask, while `current` holds.
 *  Quiet: what it writes is offered as restored mail and wakes no chat, so it starts no agent. */
export async function settleEndedChats(
  db: OrchestrationDb,
  runtimeId: string,
  deps: WorkerTurnStopReportDeps,
  skip: EndedChatSkips,
  current: () => boolean,
  deliverRestored: (mailbox: string) => void
): Promise<void> {
  const before = db.db.prepare('SELECT MAX(sequence) AS last FROM messages').get()?.last ?? 0
  const olderMail = db.db.prepare(
    `SELECT 1 FROM messages WHERE to_handle = ? AND read = 0 AND delivered_at IS NULL
      AND sequence <= ? LIMIT 1`
  )
  const quiet: WorkerTurnStopReportDeps = {
    ...deps,
    notify: (mailbox) => {
      // Mail restored from before this start keeps its own rules.
      offerRestoredMailOnlyToRunningAgent(mailbox, !olderMail.get(mailbox, before))
      deliverRestored(mailbox)
    }
  }
  const asks = db.db.prepare(
    'SELECT message_id FROM question_threads WHERE run_id = ? AND taken_by = ? AND told IS NULL'
  )
  const seen = new Set<string>()
  for (const sessionId of roleHolders(db)) {
    if (seen.has(sessionId)) {
      continue
    }
    seen.add(sessionId)
    await new Promise((resolve) => setImmediate(resolve))
    if (!current()) {
      return
    }
    for (const mailbox of settleEndedChat(db, runtimeId, sessionId, quiet, skip)) {
      if (mailbox.startsWith('run:')) {
        for (const { message_id } of asks.all(mailbox.slice('run:'.length), NO_READER)) {
          quietlyDroppedAsks.add(String(message_id))
        }
      }
    }
  }
}
