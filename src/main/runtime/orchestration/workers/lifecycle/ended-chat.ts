// The one place a chat's work is settled as the chat ends: its open Dispatches end through its worker's
// exit and its Runs lose their coordinator. It runs before the chat store records the end, so a crash
// between the two leaves the work settled and nothing to repair.
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import type { Bot } from '../../../../../shared/bot-types'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../addressing/session-lineage/structured-session-lineage'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { retireCoordinatorChatRuns } from '../../db/runs/retired-coordinator-runs'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { observeWorkerEnd, type WorkerEnd } from './worker-exit-observation'

/** `forgotten`: the chat holds no Dispatch Orca would report, so only its Runs are unbound. */
export type ChatEnd = 'closed' | 'deleted' | 'forgotten'

const ENDED = {
  closed: { error: "The worker's chat was closed in Orca", cause: 'it was closed in Orca' },
  deleted: { error: "The worker's chat was deleted in Orca", cause: 'its chat was deleted' }
}

/** How a chat worker's Dispatch ends with its chat. */
export function endedChatWorkerEnd(
  end: 'closed' | 'deleted',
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
    gone: { reason: 'lost', cause, lastOutput: undefined }
  }
}

export type ChatWorkDeps = WorkerTurnStopReportDeps & {
  /** Undefined while the bot list can't be read: then no chat counts as a plain one. */
  bots: () => readonly Pick<Bot, 'folderWorkspaceId'>[] | undefined
}

/** Settles the work of the lineage `sessionId` runs now: each open Dispatch it works ends through its
 *  worker's exit, then its local Runs are unbound. A bot's chat is left to its handover. Idempotent;
 *  never throws. */
export function settleChatWork(
  db: OrchestrationDb,
  runtimeId: string,
  sessionId: string,
  end: ChatEnd,
  deps: ChatWorkDeps
): void {
  try {
    const store = readAgentSessionRecordStore()
    const live = store && lineageLiveSession(store, sessionId)
    if (!live || live.sessionId !== sessionId) {
      return
    }
    const dispatches = end === 'forgotten' ? [] : chatWorkerDispatches(sessionId, db)
    const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId, store) : null
    const runs = root
      ? db.runsBoundToCoordinator({ orcaSessionId: root, paneKey: null, terminalHandle: null })
      : []
    const bots = dispatches.length > 0 || runs.length > 0 ? deps.bots() : []
    if (!bots || botOfHomeWorkspace(bots, live.location.workspaceId) !== null) {
      return
    }
    for (const { dispatch, from } of dispatches) {
      const state = db.getWorkerDispatch(dispatch.id)?.state
      // A start still being decided reports its own outcome; a paired Dispatch ends on its own host.
      if (
        db.getFederatedDispatch(dispatch.id) ||
        state === 'starting' ||
        state === 'start_unknown'
      ) {
        continue
      }
      const ended = endedChatWorkerEnd(
        end === 'deleted' ? 'deleted' : 'closed',
        `ended:${sessionId}`,
        from
      )
      observeWorkerEnd(db, runtimeId, dispatch, ended, deps)
    }
    if (root && runs.length > 0) {
      retireCoordinatorChatRuns(db, root, (run) => !db.getPeerRun(run.id))
    }
  } catch (error) {
    console.warn('[orchestration] a chat was not settled as it ended', sessionId, error)
  }
}
