// A chat that ended (closed, its workspace removed, or deleted) holds no more work: its open Dispatches
// end through its worker's exit and its Runs lose their coordinator. The end stays readable in the chat
// store, so a pass over saved rows settles whatever a lost hint or crash left.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { retireCoordinatorChatRuns } from '../../db/runs/retired-coordinator-runs'
import { mailTakerKey } from '../../db/messages/mail-taker'
import { settlingAtStart } from '../../db/questions/readerless-run-questions'
import { structuredSessionMailReach } from '../../mailbox/routing/structured-session-mail-address'
import {
  observeStructuredWorker,
  resolveStructuredWorkerIdentity
} from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { chatDeletedHere } from './chat-assignee'
import { observeWorkerEnd, type WorkerEnd } from './worker-exit-observation'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import type { Bot } from '../../../../../shared/bot-types'

export type ChatEnd = 'closed' | 'workspace-gone' | 'deleted'

const ENDED_FENCE = 'ended:'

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

/** Read as each chat is judged: any earlier id of a workspace that still exists is a rename, and while
 *  the bot list can't be read no chat counts as a plain one. */
export function endedChatSkips(
  store: Pick<RuntimeStore, 'getAllWorktreeMeta'>,
  bots: () => readonly Pick<Bot, 'folderWorkspaceId'>[] | undefined
): EndedChatSkips {
  return {
    botHome: (workspaceId) => {
      const list = bots()
      return !list || botOfHomeWorkspace(list, workspaceId) !== null
    },
    renamed: (workspaceId) =>
      Object.values(store.getAllWorktreeMeta()).some(
        (meta) => meta.priorWorktreeIds?.includes(workspaceId) === true
      )
  }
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
  const reach = structuredSessionMailReach(store, record, db)
  const { workspaceId } = record.location
  return reach.kind !== 'ended' ||
    reach.reason === 'worker-identity-lost' ||
    skip.botHome(workspaceId) ||
    (reach.reason === 'workspace-gone' && skip.renamed(workspaceId))
    ? undefined
    : reach.reason
}

/** Ends the chat's open Dispatches through its worker's exit, then unbinds its local Runs; each write
 *  stands alone and a later pass finds what a crash between them left. */
export function vacateEndedChat(
  db: OrchestrationDb,
  runtimeId: string,
  sessionId: string,
  end: ChatEnd,
  deps: WorkerTurnStopReportDeps,
  store: AgentSessionRecordReader
): void {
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
    const fence = `${ENDED_FENCE}${sessionId}`
    const ended = endedChatWorkerEnd(db, runtimeId, dispatch.id, end, fence, from)
    observeWorkerEnd(db, runtimeId, dispatch, ended, deps)
  }
  retireCoordinatorChatRuns(db, sessionId, (run) => !db.getPeerRun(run.id))
}

/** One chat a hint names, or the pass reaches; never throws. */
export function settleEndedChat(
  db: OrchestrationDb,
  runtimeId: string,
  sessionId: string,
  deps: WorkerTurnStopReportDeps,
  skip: EndedChatSkips
): void {
  try {
    const store = writableChatStore()
    const end = store && holdsRole(db, sessionId) && chatEnd(sessionId, db, store, skip)
    if (store && end) {
      vacateEndedChat(db, runtimeId, sessionId, end, deps, store)
    }
  } catch (error) {
    console.warn('[orchestration] an ended chat was not settled', sessionId, error)
  }
}

/** An open Dispatch it works, or a Run it coordinates. */
function holdsRole(db: OrchestrationDb, sessionId: string): boolean {
  return (
    chatWorkerDispatches(sessionId, db).length > 0 ||
    (isOrcaSessionId(sessionId) &&
      db.runsBoundToCoordinator({ orcaSessionId: sessionId, paneKey: null, terminalHandle: null })
        .length > 0)
  )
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

/** All of a mailbox's unread mail was written by settling ended chats: the lost report or unread-mail
 *  bounce of a Dispatch it ended, or the notice of an ask a Run's unbind dropped. It resumes no
 *  idle-evicted chat. */
const ONLY_REPAIR_MAIL = `SELECT MIN(COALESCE(
    CASE WHEN json_valid(m.payload) THEN (json_extract(m.payload, '$.stopReason') = 'lost'
      OR json_extract(m.payload, '$.kind') = 'ended') AND EXISTS (
      SELECT 1 FROM worker_presence p WHERE p.dispatch_id = json_extract(m.payload, '$.dispatchId')
        AND p.presence = 'gone' AND p.fence LIKE '${ENDED_FENCE}%') END
    OR EXISTS (SELECT 1 FROM question_threads q WHERE q.message_id = m.reply_to
      AND q.taken_by = '${NO_READER}' AND q.told = 'dropped'), 0)) AS only
  FROM messages m WHERE m.to_handle = ? AND m.read = 0`

export function holdsOnlyRepairMail(db: OrchestrationDb, mailbox: string): boolean {
  return db.db.prepare(ONLY_REPAIR_MAIL).get(mailbox)?.only === 1
}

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
  const quiet: WorkerTurnStopReportDeps = { ...deps, notify: (mailbox) => deliverRestored(mailbox) }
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
    settlingAtStart.run(true, () => settleEndedChat(db, runtimeId, sessionId, quiet, skip))
  }
}
