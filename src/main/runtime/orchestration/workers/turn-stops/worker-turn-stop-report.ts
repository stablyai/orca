import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { hasOutboundCoordinatorReport } from '../../db/messages/dispatch-outbound-coordinator-report'
import { rejectedReportInTurn } from '../../db/messages/rejected-worker-report'
import { shortHash } from '../../db/messages/short-hash'
import type {
  DispatchContextRow,
  RemoteDispatchAttachmentRow
} from '../../db/orchestration-records'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import type { WorkerApprovalPayload } from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import { recordRemoteQuotaReceipt, relayWorkerReport } from './worker-stop-report-relay'
import { describeApprovalClosed } from './worker-approval-text'
import { describeStop, describeStopSubject } from './worker-turn-stop-wording'
import type { AgentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import type { RedirectedMailWaits } from './redirected-mail-waits'
import type { UnconfirmedStartEvidence } from './unconfirmed-start-evidence'
import type { UsageLimitFacts } from './chat-worker-usage-limit-read'
import type { ApprovalCoordinator } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-coordinator-approval-hold'
import type { UsageLimitStallTimers } from './chat-worker-usage-limit-stall'

export type WorkerTurnStopReason =
  | 'finished'
  | 'interrupted'
  | 'errored'
  | 'needs-input'
  | 'exited'
  | 'lost'
  | 'start-unconfirmed'
  | 'start-blocked'
  | 'never-ready'
  /** The start failed before its worker ran, so nothing of it was lost. */
  | 'start-failed'
  /** The turn ended while background tasks the worker started still run: passive presence, not a stop alert. */
  | 'background-wait'

export type WorkerTurnStop = {
  /** The worker's own mailbox identity: terminal handle, chat address or structured worker handle. */
  from: string
  reason: WorkerTurnStopReason
  /** Coordinator mail the worker had taken when the stop was seen; mail it takes later is its next turn's. */
  mailTaken?: number
  /** Highest sequence among coordinator messages consumed when the stop was seen. */
  latestCoordinatorSequence?: number
  lastOutput: string | undefined
  /** For `needs-input`: the turn ended asking for a reply, which a message answers; else a prompt does. */
  awaitsReply?: boolean
  /** A permission prompt Orca can answer; its id keys the report. */
  approval?: WorkerApprovalPayload
  /** When the stopping turn began, on this host's clock; absent when unknown, which mutes nothing. */
  turnStartedAt?: number
  /** Highest message (or relay) sequence before the stopping turn began; rejects prior-turn reports in the same second. */
  turnStartedAfterSequence?: number
  /** Why the worker went away, for an `exited`, `lost` or `start-failed` stop. */
  cause?: string
  /** A person closed its chat, so it is not to be started again unasked. */
  closedBy?: 'user'
  /** Optional sanitized warning attached to a `start-failed` stop. */
  warning?: string
  /** An exited chat: mail starts it again, keeping its history. */
  restartsOnMail?: true
  /** For `exited`: the worker was working when its agent ended. */
  midTurn?: true
  /** For `never-ready`: no screen only a person answers was up when time ran out. */
  agentUnresponsive?: true
  /** For `start-failed`: the typed failure that kept the agent from starting. */
  startFailureKind?: string
  /** The turn made no progress, with no tool running, past the model-wait limit; it still runs. */
  hung?: true
  /** The silent stretch of a `hung` stop: another stretch is another stop. */
  hungStretch?: string
  /** What the worker left behind, such as the workspace of a start that failed. */
  leftover?: string
  /** A start that never got a terminal has no output to read. */
  neverStarted?: true
  /** For `start-blocked`: the screen a person must answer, and when the start fails if its agent
   *  is still not ready; a reused terminal's start waits however long the person takes. */
  blockedStart?: { screen: string; readyBy?: number; signIn?: true }
  /** For `start-unconfirmed`: where the brief waits, which decides how to check it. */
  startSurface?: 'terminal' | 'chat' | 'argv'
  /** For `start-unconfirmed`: when the brief and its Enter went in, and what the terminal showed since. */
  startEvidence?: UnconfirmedStartEvidence
  /** How its going away settled the Dispatch; absent while the Dispatch stays open. */
  settled?: 'failed' | 'circuit_broken'
  /** A chat request that failed, reported in the chat's own error words. */
  requestError?: WorkerRequestError
  /** For `background-wait`: when the turn ended, what its background tasks run, and the pane whose
   *  row showed it (absent on a paired server's relayed copy). */
  backgroundWait?: AgentBackgroundWait & { paneKey?: string; chat?: true; fallbackPending?: true }
}

/** What the report of a rest, as opposed to a worker gone, carries. */
export type WorkerRestFact =
  | 'from'
  | 'lastOutput'
  | 'awaitsReply'
  | 'approval'
  | 'turnStartedAt'
  | 'turnStartedAfterSequence'
  | 'mailTaken'
  | 'latestCoordinatorSequence'
  | 'requestError'
  | 'startSurface'
  | 'startEvidence'
  | 'blockedStart'
  | 'backgroundWait'

export type WorkerRequestError = {
  text: string
  detail?: string
  /** The shared failure kind, when the failure was typed. */
  kind?: string
  /** Minimum CLI release from `modelUnavailableUpdate`, when the error sentence already advises updating. */
  agentUpdate?: string
  /** Claude's gateway refused the model, so updating the CLI would not help. */
  gatewayModelRefusal?: true
  /** A usage limit's reset and, when Orca continues the worker by itself, when (epoch ms). */
  usageLimit?: UsageLimitFacts
  /** Orca automatically continued this worker once after the error; normal status notice, not an action alert. */
  autoContinued?: true
  /** Orca already used this Dispatch's one automatic continuation; this recurrence escalates for coordinator action. */
  autoContinueExhausted?: true
  /** A terminal's failure, held back like its other rests while it waits for mail; a chat's is not. */
  heldByWaits?: true
  /** What the coordinator's mail carries about the failed request. */
  facts: Record<string, unknown>
}

export type WorkerTurnStopDispatch =
  | { kind: 'local'; dispatch: DispatchContextRow }
  | { kind: 'remote'; attachment: Pick<RemoteDispatchAttachmentRow, 'dispatch_id' | 'task_id'> }

export type WorkerTurnStopReportDeps = {
  getDb: () => OrchestrationDb | null
  /** `check --wait` holds a `dispatch:<id>` waiter: a deliberate wait. */
  isWaitingForMail: (mailbox: string) => boolean
  /** The same wait on the worker's own Run, where its Dispatch's mail is redirected. */
  redirectedMailWaits?: Pick<RedirectedMailWaits, 'hold' | 'release'>
  notify: (handle: string, messageType: string, committedEscalationId?: string) => void
  retryGoneReport?: (dispatchId: string, retry: () => Promise<boolean>) => void
  /** Tries again to report a rest that could not be saved, until the worker does something new. */
  retryRestReport?: (dispatchId: string, retry: () => Promise<boolean>) => void
  dropRestReport?: (dispatchId: string) => void
  /** A retried report of a terminal's approval went out, so its close owes a closing line. */
  markApprovalReported?: (approvalId: string) => void
  /** Whether a mailbox reaches a chat coordinator, whose user sees the approval card; unknown reads as no. */
  isChatMailbox?: (mailbox: string) => boolean
  /** The coordinator open here that a mailbox reaches; unknown reads as none. */
  liveCoordinator?: (mailbox: string) => ApprovalCoordinator | null
  /** Whether the user lets coordinator agents allow this machine's workers' prompts; unknown reads as no. */
  coordinatorApprovals?: () => boolean
  /** A chat whose turn ended while its own background tasks run: its background waits own that rest. */
  chatWaitsOnBackground?: (sessionId: string) => boolean
  /** Silence, not the agent, ended this chat's last turn: its model-wait watch reports it instead. */
  chatTurnEndInferred?: (sessionId: string) => boolean
  /** A chat whose open turn waits on a command it moved to the background. */
  chatRunsInTurnBackgroundCommand?: (sessionId: string) => boolean
  /** When the chat's latest planned sleep ends, or ended. */
  chatSleepingUntil?: (sessionId: string) => number | undefined
  /** A person stopped this chat's background work at or after `since`. */
  backgroundStopRequestedSince?: (sessionId: string, since: number) => boolean
  /** Subscribe to live background-stop requests so pending fallback wakes settle durably at once. */
  onBackgroundStopRequested?: (listener: (sessionId: string) => void) => () => void
  /** Binds the runtime's pending-fallback check into `chatWaitsOnBackground`. */
  bindPendingFallback?: (hasPendingFallback: (paneKey: string) => boolean) => void
  /** A chat worker's usage limit Orca promised to continue: its coordinator hears again if it never does. */
  usageLimitStall?: UsageLimitStallTimers
  /** True when Orca takes this stop over by starting the Task on the worker's next fallback agent;
   *  `report` sends the usual report instead, when that move cannot happen. `stored` runs once the
   *  move's mail is written, so the stop stays pending on disk until then. */
  agentFallback?: (
    db: OrchestrationDb,
    dispatch: DispatchContextRow,
    stop: WorkerTurnStop,
    report: () => boolean,
    stored: () => void,
    presence?: WorkerStopPresence
  ) => boolean
}

/** The presence generation a stop is written under, and a read of the worker's current one. */
export type WorkerStopPresence = { generation: number; current: () => number | null }

export function workerTurnStopDispatchId(target: WorkerTurnStopDispatch): string {
  return target.kind === 'local' ? target.dispatch.id : target.attachment.dispatch_id
}

/** Waiting on mail or a live background task, or a clean finish that already reported or rests on its
 *  own question, rejected report or helpers, is deliberate. A failed request a chat showed never is. */
export function isDeliberateRest(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  stop: Pick<
    WorkerTurnStop,
    | 'reason'
    | 'turnStartedAt'
    | 'turnStartedAfterSequence'
    | 'mailTaken'
    | 'latestCoordinatorSequence'
    | 'requestError'
    | 'backgroundWait'
  >,
  deps: Pick<WorkerTurnStopReportDeps, 'isWaitingForMail' | 'redirectedMailWaits'>
): boolean | 'reported' | { mailboxes: string[] } {
  const dispatchId = workerTurnStopDispatchId(target)
  if (stop.reason === 'interrupted' || (stop.requestError && !stop.requestError.heldByWaits)) {
    return false
  }
  if (stop.reason === 'background-wait') {
    return true
  }
  const dispatchWait = deps.isWaitingForMail(`dispatch:${dispatchId}`)
  if (stop.reason !== 'finished') {
    return dispatchWait
  }
  const runWait = deps.redirectedMailWaits?.hold(db, dispatchId)
  if (
    dispatchWait ||
    db.questions.awaitsAnswerToLatestQuestion(dispatchId) ||
    (target.kind === 'local' && db.dispatchLookup.hasOpenHelperDispatch(dispatchId))
  ) {
    return runWait ?? true
  }
  if (hasOutboundCoordinatorReport(db, target, stop)) {
    return 'reported'
  }
  return runWait ?? rejectedReportInTurn(db, dispatchId, stop.turnStartedAt)
}

/** Writes a stop report under `id`; `stored` runs in the same transaction as a local report's mail.
 *  True when the report is in the coordinator's mail, or queued for its Run home. */
export function sendWorkerReport(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  stop: WorkerTurnStop,
  id: string,
  deps: WorkerTurnStopReportDeps,
  stored: () => void = () => {},
  presence?: WorkerStopPresence
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  if (
    target.kind === 'local' &&
    deps.agentFallback?.(
      db,
      target.dispatch,
      stop,
      () =>
        sendWorkerReport(db, target, stop, id, { ...deps, agentFallback: undefined }, () => {
          stored()
          db.fallbackResults.clear(dispatchId)
        }),
      stored,
      presence
    )
  ) {
    return true
  }
  const subject = describeStopSubject(stop)
  const payload = {
    dispatchId,
    handle: stop.from,
    ...(stop.requestError ? stop.requestError.facts : { stopReason: stop.reason }),
    ...(stop.closedBy ? { closedBy: stop.closedBy } : {}),
    ...(stop.approval ? { approval: stop.approval } : {})
  }
  // A worker_done its Run home has not acknowledged yet is still a report.
  if (target.kind === 'remote' && db.relayReports.hasPendingFederatedWorkerReport(dispatchId)) {
    return false
  }
  const woken: [string, string][] = []
  let relaySequence: number | undefined
  let sent: boolean
  try {
    // The report and the worker's reporting state commit together.
    sent = runLifecycleWriteTransaction(db.db, 'worker_stop_report', () => {
      const inMail =
        target.kind === 'local'
          ? mailWorkerReport(db, target.dispatch, stop, { id, subject, payload }, deps, woken)
          : relayWorkerReport(
              db,
              target.attachment,
              stop,
              { id, subject, payload },
              deps,
              (sequence) => {
                relaySequence = sequence
              }
            )
      if (inMail) {
        stored()
      }
      return inMail
    })
  } catch (error) {
    console.warn('[orchestration] failed to send a worker stop report', dispatchId, error)
    return false
  }
  if (sent && relaySequence !== undefined && !db.db.isTransaction) {
    recordRemoteQuotaReceipt(db, dispatchId, stop, id, relaySequence)
  }
  // Wake the coordinator only once the report commits.
  for (const [handle, type] of woken) {
    try {
      deps.notify(handle, type, id)
    } catch (error) {
      console.warn('[orchestration] waking for a worker stop report failed', handle, error)
    }
  }
  deps.usageLimitStall?.reported(dispatchId, sent ? stop.requestError?.facts : undefined)
  return sent
}

export type WorkerReportMail = { id: string; subject: string; payload: Record<string, unknown> }

/** True when this report or an earlier copy is stored in the mailbox. */
function mailWorkerReport(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  stop: WorkerTurnStop,
  { id, subject, payload }: WorkerReportMail,
  deps: WorkerTurnStopReportDeps,
  woken: [string, string][]
): boolean {
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id,
      from: stop.from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) => ({
        subject,
        body: describeStop(stop, {
          task,
          taskId: dispatch.task_id,
          dispatchId: dispatch.id,
          chatCoordinator: deps.isChatMailbox?.(dispatchReportMailbox(db, dispatch)) === true,
          taskReady: db.tasks.getTask(dispatch.task_id)?.status === 'ready',
          coordinatorApprovals: deps.coordinatorApprovals?.() === true
        })
      }),
      payload: { taskId: dispatch.task_id, ...payload },
      ...(stop.requestError?.autoContinued ? { notice: true as const } : {})
    },
    (handle, type) => woken.push([handle, type])
  )
  return db.inbox.getMessageById(id) !== undefined
}

const FAILED_LEAD_FENCE_PREFIX = 'failed-lead:'

/** Names a lead turn that failed under live children by its end: a restart that remints the process id,
 *  a prompt in between, or the later all-clear is the same failure, under one stable report id. */
export function failedLeadTurnFence(since: number): string {
  return `${FAILED_LEAD_FENCE_PREFIX}${since}`
}

const APPROVAL_FENCE_MARK = ':approval:'

export function isFailedLeadTurnFence(fence: string | null): fence is string {
  return fence?.startsWith(FAILED_LEAD_FENCE_PREFIX) === true
}

/** The fence of a rest on a tool approval, which leaves its turn unfinished. */
export function approvalRestFence(rest: string, approvalId: string): string {
  return `${rest}${APPROVAL_FENCE_MARK}${approvalId}`
}

export function isApprovalRestFence(fence: string | null): boolean {
  return fence?.includes(APPROVAL_FENCE_MARK) === true
}

/** A stable message id: writing the same report twice is a no-op. */
export function stopReportId(dispatchId: string, stopKey: string): string {
  return `msg_stop_${shortHash([dispatchId, stopKey])}`
}

/** One stable id per rest: writing it twice, here or at a Run home, is a no-op. */
export function presenceReportId(dispatchId: string, generation: number): string {
  return `msg_rest_${shortHash([dispatchId, generation])}`
}

/** Approvals open and close on their own, so each keeps one report whatever the worker does meanwhile. */
export function approvalReportId(dispatchId: string, approvalId: string): string {
  return stopReportId(dispatchId, `approval:${approvalId}`)
}

/** The one closing line for a reported approval; the same stable id makes a second closer a no-op. */
export function reportWorkerApprovalClosed(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  closed: { from: string; approval: WorkerApprovalPayload; selfAnswered?: boolean },
  deps: Pick<WorkerTurnStopReportDeps, 'notify'>,
  /** Names how an already-closed prompt closed: its card's receipt changes, the coordinator is not woken. */
  refines = false
): void {
  const { approval, selfAnswered = false } = closed
  const status = db.dispatches.getDispatchContextById(dispatch.id)?.status
  // Unanswered, and its worker already ended: the card reads that on its own, and the coordinator
  // was told the worker ended; a second notice adds nothing.
  if (!approval.outcome?.decision && status !== 'pending' && status !== 'dispatched') {
    return
  }
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id: stopReportId(
        dispatch.id,
        `approval:${approval.approvalId}:${refines ? 'refined' : 'closed'}`
      ),
      from: closed.from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: () => ({
        subject: approval.outcome?.decision ? 'Worker approval answered' : 'Worker approval closed',
        body: describeApprovalClosed(approval)
      }),
      payload: { taskId: dispatch.task_id, dispatchId: dispatch.id, handle: closed.from, approval },
      // Only a person at the worker's terminal can answer it now: that needs the coordinator to act.
      ...(approval.outcome?.by === 'terminal-only' ? {} : { notice: true as const }),
      // The caller owns this report mailbox and already received the synchronous answer receipt.
      ...(selfAnswered ? { handled: true as const } : {})
    },
    refines || selfAnswered ? () => {} : deps.notify
  )
}
