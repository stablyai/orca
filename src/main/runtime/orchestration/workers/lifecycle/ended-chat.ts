// The one place a chat's work is settled as the chat ends: its open Dispatches end through its worker's
// exit and its Runs lose their coordinator. It runs before the chat store records the end, so a crash
// between the two leaves the work settled and nothing to repair.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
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

/** Settles the work of each chat that runs its lineage now: each open Dispatch it works ends through its
 *  worker's exit, then its Runs are unbound (a closed chat's peer Runs stay). A bot's chat is left to
 *  its handover, and a chat already closed keeps what it held unless `hidden`: this end just closed it. Idempotent; never throws.
 *  Returns the chats it judged ending; without a database it only judges them. */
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
    const store = conversationRecordReader(records)
    const chats: { sessionId: string; root: string | null; workspaceId: string }[] = []
    for (const sessionId of sessionIds) {
      const record = store.getRecord(sessionId)
      if (
        record &&
        clearedInto(record) === null &&
        !(end === 'closed' && !hidden && records.isSessionExplicitlyClosed?.(sessionId))
      ) {
        const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId, store) : null
        chats.push({ sessionId, root, workspaceId: record.location.workspaceId })
      }
    }
    if (!db) {
      return chats.map(({ sessionId }) => sessionId)
    }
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
        home = !bots || botOfHomeWorkspace(bots, workspaceId) !== null
        botHomes.set(workspaceId, home)
      }
      return home
    }
    for (const { sessionId, root, workspaceId } of chats) {
      try {
        const dispatches = end === 'forgotten' ? [] : chatWorkerDispatches(sessionId, db)
        const runRoot = root && coordinating.has(root) ? root : null
        if ((dispatches.length === 0 && !runRoot) || isBotHome(workspaceId)) {
          continue
        }
        settleOneChat(db, runtimeId, sessionId, dispatches, runRoot, end, deps)
      } catch (error) {
        console.warn('[orchestration] a chat was not settled as it ended', sessionId, error)
      }
    }
    return chats.map(({ sessionId }) => sessionId)
  } catch (error) {
    console.warn('[orchestration] a chat was not settled as it ended', sessionIds[0], error)
    return []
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

function settleOneChat(
  db: OrchestrationDb,
  runtimeId: string,
  sessionId: string,
  dispatches: ReturnType<typeof chatWorkerDispatches>,
  root: string | null,
  end: ChatEnd,
  deps: ChatWorkDeps
): void {
  // A system close stops the agent before it hides; a person's close of a running one stops it after.
  const processExited = structuredSessionCloseSettled(sessionId)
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
