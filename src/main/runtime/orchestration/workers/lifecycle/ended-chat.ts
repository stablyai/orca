// The one place a chat's work is settled as the chat ends: its open Dispatches end through its worker's
// exit and its Runs lose their coordinator. A close settles before the chat store records it, so a crash
// between the two leaves the work settled; a delete or sweep, which the store can refuse, settles once it
// lands, as delete always released its Runs.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { yieldToEventLoop } from '../../../../../shared/concurrency/event-loop-yield'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../../shared/bot-types'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  clearedInto,
  conversationRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { retireCoordinatorChatRuns } from '../../db/runs/retired-coordinator-runs'
import { structuredSessionCloseSettled } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { observeWorkerEnd, type WorkerEnd } from './worker-exit-observation'

/** `forgotten`: the chat holds no Dispatch Orca would report, so only its Runs are unbound. */
export type ChatEnd = 'closed' | 'deleted' | 'forgotten'

/** Reads the chats as they end; returns what to run once the end commits, with the chats it removed.
 *  A sweep's settle resolves once every chat it removed is settled. */
export type ChatsEnding = (
  sessionIds: readonly string[],
  end: ChatEnd
) => ((removed?: readonly string[]) => void | Promise<void>) | undefined

// Chats a sweep settles per event-loop turn, so a whole folder never blocks the host in one callback.
const SWEEP_SETTLES_PER_TURN = 20

const ENDED = {
  closed: { error: "The worker's chat was closed in Orca", cause: 'it was closed in Orca' },
  deleted: { error: "The worker's chat was deleted in Orca", cause: 'its chat was deleted' }
}

/** How a chat worker's Dispatch ends with its chat; `processExited` only once its agent's exit is proven. */
export function endedChatWorkerEnd(
  end: 'closed' | 'deleted',
  fence: string,
  from: string,
  processExited = false
): WorkerEnd {
  const { error, cause } = ENDED[end]
  return {
    fence,
    from,
    error,
    options: { workerProcessExited: true, terminationReason: 'operator_close' },
    // Unproven, a worker-stop in flight settles its own stop once its close returns.
    processExited,
    gone: { reason: 'lost', cause, lastOutput: undefined }
  }
}

export type ChatWorkDeps = WorkerTurnStopReportDeps & {
  /** Undefined while the bot list can't be read: then no chat counts as a plain one. */
  bots: () => readonly Pick<Bot, 'folderWorkspaceId'>[] | undefined
}

// Roots that coordinate a Run, from the indexed coordinator column; a peer Run only when the second
// parameter is 1.
const COORDINATING_SQL = `SELECT s.value AS root FROM json_each(?) AS s
  WHERE EXISTS (SELECT 1 FROM runs r
    WHERE r.coordinator_orca_session_id = s.value AND r.legacy = 0
      AND (? OR NOT EXISTS (SELECT 1 FROM peer_runs p WHERE p.run_id = r.id)))`

type EndingChat = {
  sessionId: string
  root: OrcaSessionId | null
  workspaceId: string
  /** A deleted chat's agent exit, read while its record still exists. */
  exited?: boolean
}
type RecordStore = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>['deps']['store']

/** The chats that run their lineage now; a chat already closed counts only if `hidden`: this end just
 *  closed it. A delete or sweep reads untitled records: it never shows them. */
function endingChats(
  records: RecordStore,
  sessionIds: readonly string[],
  end: ChatEnd,
  hidden: boolean
): EndingChat[] {
  const writable = (id: string) => {
    const selected = records.selectWritableRecord(id)
    return selected.kind === 'writable' ? selected.record : null
  }
  const lineage = conversationRecordReader(records)
  const chats: EndingChat[] = []
  for (const sessionId of sessionIds) {
    const record = end === 'closed' ? records.getConversation(sessionId) : writable(sessionId)
    if (
      record &&
      clearedInto(record) === null &&
      !(end === 'closed' && !hidden && records.isSessionExplicitlyClosed?.(sessionId))
    ) {
      chats.push({
        sessionId,
        root: isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId, lineage) : null,
        workspaceId: record.location.workspaceId,
        ...(end === 'deleted' ? { exited: structuredSessionCloseSettled(sessionId) } : {})
      })
    }
  }
  return chats
}

/** Settles the work of each chat that runs its lineage now: each open Dispatch it works ends through its
 *  worker's exit, then its Runs are unbound (a closed chat's peer Runs stay). A bot's chat is left to
 *  its handover, and a chat already closed keeps what it held unless `hidden`: this end just closed it.
 *  Idempotent; never throws. Returns the chats it judged ending; without a database it only judges them. */
export function settleChatWork(
  db: OrchestrationDb | null,
  runtimeId: string,
  sessionIds: readonly string[],
  end: ChatEnd,
  deps: ChatWorkDeps,
  hidden = false
): string[] {
  try {
    const records = getStructuredAgentSessionHost()?.deps.store
    // A read-only journal refuses the end this settles for.
    if (!records || records.readOnly) {
      return []
    }
    const chats = endingChats(records, sessionIds, end, hidden)
    if (db) {
      drain(settleEndingChats(db, runtimeId, chats, end, deps))
    }
    return chats.map(({ sessionId }) => sessionId)
  } catch (error) {
    console.warn('[orchestration] a chat was not settled as it ended', sessionIds[0], error)
    return []
  }
}

function drain(settles: Iterable<void>): void {
  for (const _ of settles) {
    // Each step settled one chat.
  }
}

/** Settles the chats in order, one step per chat whose work it settled. */
function* settleEndingChats(
  db: OrchestrationDb,
  runtimeId: string,
  chats: readonly EndingChat[],
  end: ChatEnd,
  deps: ChatWorkDeps
): Generator<void> {
  const roots = chats.flatMap(({ root }) => (root ? [root] : []))
  const coordinating = new Set(
    roots.length === 0
      ? []
      : db.db
          .prepare(COORDINATING_SQL)
          .all(JSON.stringify(roots), end === 'closed' ? 0 : 1)
          .map((row) => String(row.root))
  )
  let bots: ReturnType<ChatWorkDeps['bots']> | null = null
  const botHomes = new Map<string, boolean>()
  const isBotHome = (workspaceId: string): boolean => {
    bots ??= deps.bots()
    let home = botHomes.get(workspaceId)
    if (home === undefined) {
      // Only a folder workspace can be a bot's home.
      home =
        !bots ||
        (workspaceId.startsWith(folderWorkspaceKey('')) &&
          botOfHomeWorkspace(bots, workspaceId) !== null)
      botHomes.set(workspaceId, home)
    }
    return home
  }
  for (const chat of chats) {
    try {
      const dispatches =
        end === 'forgotten' ? [] : chatWorkerDispatches(chat.sessionId, db, chat.root ?? undefined)
      const runRoot = chat.root && coordinating.has(chat.root) ? chat.root : null
      if ((dispatches.length === 0 && !runRoot) || isBotHome(chat.workspaceId)) {
        continue
      }
      settleOneChat(db, runtimeId, chat, dispatches, runRoot, end, deps)
    } catch (error) {
      console.warn('[orchestration] a chat was not settled as it ended', chat.sessionId, error)
    }
    yield
  }
}

/** A closing hide's settle, before its commit; returns the settle to run again once it commits, for
 *  work admitted to these chats while the hide was being written, including in a database created then. */
export function settleClosingChats(
  openDb: () => OrchestrationDb | null,
  runtimeId: string,
  sessionIds: readonly string[],
  deps: ChatWorkDeps
): (() => void) | undefined {
  const ending = settleChatWork(openDb(), runtimeId, sessionIds, 'closed', deps)
  return ending.length
    ? () => void settleChatWork(openDb(), runtimeId, ending, 'closed', deps, true)
    : undefined
}

/** A delete or sweep settles only once its commit lands: the writer can still refuse it until then.
 *  Reads each chat's identity now, while its record exists, and returns the settle for the chats the
 *  commit removed (all of them when not named), including work admitted while it was written. A delete
 *  settles its one lineage at once; a sweep settles a bounded group per turn and resolves when done. */
export function settleChatsOnCommit(
  openDb: () => OrchestrationDb | null,
  runtimeId: string,
  sessionIds: readonly string[],
  end: Exclude<ChatEnd, 'closed'>,
  deps: ChatWorkDeps
): ((removed?: readonly string[]) => void | Promise<void>) | undefined {
  const records = getStructuredAgentSessionHost()?.deps.store
  const chats = records && !records.readOnly ? endingChats(records, sessionIds, end, false) : []
  if (chats.length === 0) {
    return undefined
  }
  const settles = (removed?: readonly string[]): Iterable<void> => {
    const named = removed && new Set(removed)
    const ended = named ? chats.filter(({ sessionId }) => named.has(sessionId)) : chats
    const db = ended.length ? openDb() : null
    return db ? settleEndingChats(db, runtimeId, ended, end, deps) : []
  }
  const warn = (error: unknown) =>
    console.warn('[orchestration] a chat was not settled as it ended', chats[0].sessionId, error)
  if (end === 'deleted') {
    return (removed) => {
      try {
        drain(settles(removed))
      } catch (error) {
        warn(error)
      }
    }
  }
  return async (removed) => {
    try {
      let settled = 0
      for (const _ of settles(removed)) {
        if (++settled % SWEEP_SETTLES_PER_TURN === 0) {
          await yieldToEventLoop()
        }
      }
    } catch (error) {
      warn(error)
    }
  }
}

function settleOneChat(
  db: OrchestrationDb,
  runtimeId: string,
  { sessionId, exited }: EndingChat,
  dispatches: ReturnType<typeof chatWorkerDispatches>,
  root: string | null,
  end: ChatEnd,
  deps: ChatWorkDeps
): void {
  // A system close stops the agent before it hides; a person's close of a running one stops it after.
  const processExited =
    dispatches.length > 0 && (exited ?? structuredSessionCloseSettled(sessionId))
  for (const { dispatch, from } of dispatches) {
    const state = db.getWorkerDispatch(dispatch.id)?.state
    // A paired Dispatch ends on its own host; a structured worker's undecided start reports its own outcome.
    const deciding = state === 'starting' || state === 'start_unknown'
    if (db.getFederatedDispatch(dispatch.id) || (deciding && !parseOrcaSessionAddress(from))) {
      continue
    }
    const kind = end === 'deleted' ? 'deleted' : 'closed'
    observeWorkerEnd(
      db,
      runtimeId,
      dispatch,
      endedChatWorkerEnd(kind, `ended:${sessionId}`, from, processExited),
      deps
    )
  }
  if (root) {
    // A closed chat may be reopened, so its peer Runs stay; a deleted or forgotten one never reads again.
    retireCoordinatorChatRuns(
      db,
      root,
      end === 'closed' ? (run) => !db.getPeerRun(run.id) : undefined
    )
  }
}
