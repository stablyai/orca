import { parseDispatchBriefContext } from '../../db/dispatch-context/dispatch-brief'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { noteQuestionEdge } from '../../db/messages/question-edges'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { observeWorker } from './worker-presence-report'
import { START_BLOCKED_FENCE } from './awaiting-worker-start-report'
import { WORKER_AGENT_STARTING_STAGE } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import { RETAINED_CHAT_BEFORE_BRIEF_STAGE } from '../../db/worker-dispatch/restart-cut-worker-start'
import { SUBMIT_WITHHELD_STAGE, type UnconfirmedStartEvidence } from './unconfirmed-start-evidence'
import { confirmUnknownWorkerStart } from './worker-working-observation'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

/** One fence per Dispatch: a start is unconfirmed once, whichever runtime sees it. */
const START_UNCONFIRMED_FENCE = 'start-unconfirmed'

/** One fence per Dispatch for a resume's withheld continue prompt, apart from its start's. */
const RESTART_CONTINUE_WITHHELD_FENCE = 'restart-continue-withheld'

/** One fence per held notice, named by its newest message: a later held notice is new news. */
const MAIL_NOTICE_HELD_FENCE_PREFIX = 'mail-notice-held:'

/** Stages from which the worker may hold the brief: delivery began, or its turn went unseen. */
const BRIEF_HANDED_OVER_STAGES: ReadonlySet<string> = new Set([
  'dispatch_input',
  'turn_observation',
  'turn_start_unobserved',
  SUBMIT_WITHHELD_STAGE,
  // Reported only from the restart pass: a live slow start sends no alert.
  WORKER_AGENT_STARTING_STAGE
])

/** Stages between the agent's terminal or chat opening and its brief: only a restart leaves a start unknown here. */
export const RESTART_CUT_BEFORE_BRIEF_STAGES: ReadonlySet<string> = new Set([
  'worktree_creating',
  'worktree_created',
  'terminal_readying',
  'setup_settled',
  'authority_attached'
])

export type UnconfirmedWorkerStart =
  | {
      surface: 'terminal'
      /** The terminal's last lines, when they could be read. */ screen?: string
      /** How the brief went in and what followed; see describeUnconfirmedStartEvidence. */
      evidence?: UnconfirmedStartEvidence
    }
  | { surface: 'chat' }

/** A start Orca could not see begin is told to its coordinator once; a turn seen later supersedes it. */
export function observeUnconfirmedWorkerStart(
  db: OrchestrationDb,
  dispatchId: string,
  start: UnconfirmedWorkerStart,
  deps: WorkerTurnStopReportDeps
): void {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const chat = dispatch?.assignee_orca_session_id
  const from =
    chat && isOrcaSessionId(chat)
      ? formatOrcaSessionAddress(canonicalOrcaSessionId(chat))
      : (dispatch?.assignee_handle ?? worker?.agent_terminal_handle)
  // The brief may still have arrived: a launch can carry it, and older binaries sent it unrecorded.
  const cutBeforeBrief =
    start.surface === 'chat' &&
    worker !== undefined &&
    (RESTART_CUT_BEFORE_BRIEF_STAGES.has(worker.stage) ||
      worker.stage === RETAINED_CHAT_BEFORE_BRIEF_STAGE)
  if (
    !dispatch ||
    !from ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    worker?.state !== 'start_unknown' ||
    !(cutBeforeBrief || BRIEF_HANDED_OVER_STAGES.has(worker.stage)) ||
    db.federatedDispatches.getFederatedDispatch(dispatchId)
  ) {
    return
  }
  const briefOnResume = parseDispatchBriefContext(dispatch.brief_context)?.briefOnResume
  if (briefOnResume && dispatch.brief_fetched_at) {
    confirmUnknownWorkerStart(db, dispatchId)
    return
  }
  // A resumed terminal can show the previous turn before it reads this task.
  const seen = readWorkerPresence(db, dispatchId)
  if (seen && seen.fence !== START_UNCONFIRMED_FENCE && seen.fence !== START_BLOCKED_FENCE) {
    if (seen.presence === 'gone') {
      return
    }
    if (!briefOnResume) {
      confirmUnknownWorkerStart(db, dispatchId)
      return
    }
    if (seen.reportedGeneration !== null || seen.presence === 'prompt') {
      return
    }
  }
  observeWorker(
    db,
    { kind: 'local', dispatch },
    {
      presence: 'at-rest',
      fence: START_UNCONFIRMED_FENCE,
      legacyStopKey: START_UNCONFIRMED_FENCE,
      rest: {
        from,
        reason: 'start-unconfirmed',
        startSurface: briefOnResume ? 'argv' : start.surface,
        lastOutput: start.surface === 'terminal' ? start.screen : undefined,
        ...(start.surface === 'terminal' && start.evidence ? { startEvidence: start.evidence } : {})
      }
    },
    deps
  )
}

/** A resumed terminal worker whose continue prompt Orca left unsent is told to its coordinator
 *  once, with the same advice as a start's; a turn seen later supersedes it. */
export function observeWithheldRestartContinue(
  db: OrchestrationDb,
  dispatchId: string,
  continued: { screen?: string; evidence: UnconfirmedStartEvidence },
  deps: WorkerTurnStopReportDeps
): void {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const from = dispatch?.assignee_handle
  if (
    !dispatch ||
    !from ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    db.federatedDispatches.getFederatedDispatch(dispatchId)
  ) {
    return
  }
  observeWorker(
    db,
    { kind: 'local', dispatch },
    {
      presence: 'at-rest',
      fence: RESTART_CONTINUE_WITHHELD_FENCE,
      legacyStopKey: RESTART_CONTINUE_WITHHELD_FENCE,
      rest: {
        from,
        reason: 'start-unconfirmed',
        startSurface: 'terminal',
        lastOutput: continued.screen,
        startEvidence: continued.evidence
      }
    },
    deps
  )
  noteQuestionEdge({ kind: 'dispatch', id: dispatchId })
}

/** A terminal worker, local or a paired server's, whose mailbox notice stayed in its prompt after
 *  Orca's Enters is told to its coordinator once per notice; a turn seen later supersedes it. */
export function observeHeldMailNotice(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  notice: { from: string; newestMessageId: string; screen?: string },
  deps: WorkerTurnStopReportDeps
): void {
  // A turn seen since the notice's Enter proves it was taken, and a gone worker reads no mail; an
  // alert would undo either presence.
  const presence = readWorkerPresence(db, workerTurnStopDispatchId(target))?.presence
  if (presence === 'working' || presence === 'gone') {
    return
  }
  const fence = `${MAIL_NOTICE_HELD_FENCE_PREFIX}${notice.newestMessageId}`
  observeWorker(
    db,
    target,
    {
      presence: 'at-rest',
      fence,
      legacyStopKey: fence,
      rest: {
        from: notice.from,
        reason: 'start-unconfirmed',
        startSurface: 'terminal',
        lastOutput: notice.screen,
        startEvidence: { lines: [], mailNotice: true }
      }
    },
    deps
  )
}
