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
import { stringifyRedactedPayload } from '../../terminal-authority/views/worker-terminal-redaction'
import { describeApprovalClosed } from './worker-approval-text'
import { describeStop, describeStopSubject } from './worker-turn-stop-wording'
import type { AgentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import type { ChatBackgroundTaskMeta } from './chat-model-wait-journal'
import type { UnconfirmedStartEvidence } from './unconfirmed-start-evidence'
import type { UsageLimitFacts } from './chat-worker-usage-limit-read'
import type { UsageLimitStallTimers } from './chat-worker-usage-limit-stall'
import type { WorkerWakeabilityCheck } from './worker-wake-delivery'

export type WorkerTurnStopReason =
  | 'finished'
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
  /** An exited chat: mail starts it again, keeping its history. */
  restartsOnMail?: true
  /** What the worker left behind, such as the workspace of a start that failed. */
  leftover?: string
  /** A start that never got a terminal has no output to read. */
  neverStarted?: true
  /** For `start-blocked`: the screen a person must answer, and when the start fails if its agent
   *  is still not ready. */
  blockedStart?: { screen: string; readyBy: number }
  /** For `start-unconfirmed`: where the brief waits, which decides how to check it. */
  startSurface?: 'terminal' | 'chat'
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
  notify: (handle: string, messageType: string, committedEscalationId?: string) => void
  retryGoneReport?: (dispatchId: string, retry: () => Promise<boolean>) => void
  /** Whether a mailbox reaches a chat coordinator, whose user sees the approval card; unknown reads as no. */
  isChatMailbox?: (mailbox: string) => boolean
  /** Whether the user lets coordinator agents allow this machine's workers' prompts; unknown reads as no. */
  coordinatorApprovals?: () => boolean
  /** A chat whose turn ended while its own background tasks run: its background waits own that rest. */
  chatWaitsOnBackground?: (sessionId: string) => boolean
  /** A person stopped this chat's background work at or after `since`. */
  backgroundStopRequestedSince?: (sessionId: string, since: number) => boolean
  /** Subscribe to live background-stop requests so pending fallback wakes settle durably at once. */
  onBackgroundStopRequested?: (listener: (sessionId: string) => void) => () => void
  /** Binds the runtime's pending-fallback check into `chatWaitsOnBackground`. */
  bindPendingFallback?: (hasPendingFallback: (paneKey: string) => boolean) => void
  /** A chat worker's usage limit Orca promised to continue: its coordinator hears again if it never does. */
  usageLimitStall?: UsageLimitStallTimers
  /** Checks whether a local worker can currently accept a wake message; null means wakeable. */
  checkWorkerWakeability?: WorkerWakeabilityCheck
  /** Reads live background-task metadata (`isDaemon`) from a chat's journal. */
  readChatBackgroundTasks?: (sessionId: string) => Promise<readonly ChatBackgroundTaskMeta[]>
}

export const workerTurnStopDispatchId = (target: WorkerTurnStopDispatch): string =>
  target.kind === 'local' ? target.dispatch.id : target.attachment.dispatch_id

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
  deps: Pick<WorkerTurnStopReportDeps, 'isWaitingForMail'>
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  if (stop.requestError && !stop.requestError.heldByWaits) {
    return false
  }
  if (stop.reason === 'background-wait') {
    return true
  }
  return (
    deps.isWaitingForMail(`dispatch:${dispatchId}`) ||
    (stop.reason === 'finished' &&
      (db.awaitsAnswerToLatestQuestion(dispatchId) ||
        rejectedReportInTurn(db, dispatchId, stop.turnStartedAt) ||
        hasOutboundCoordinatorReport(db, target, stop) ||
        (target.kind === 'local' && db.hasOpenHelperDispatch(dispatchId))))
  )
}

/** Writes a stop report under `id`; `stored` runs in the same transaction as a local report's mail.
 *  True when the report is in the coordinator's mail, or queued for its Run home. */
export function sendWorkerReport(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  stop: WorkerTurnStop,
  id: string,
  deps: WorkerTurnStopReportDeps,
  stored: () => void = () => {}
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  const subject = describeStopSubject(stop)
  const payload = {
    dispatchId,
    handle: stop.from,
    ...(stop.requestError ? stop.requestError.facts : { stopReason: stop.reason }),
    ...(stop.approval ? { approval: stop.approval } : {})
  }
  // A worker_done its Run home has not acknowledged yet is still a report.
  if (target.kind === 'remote' && db.hasPendingFederatedWorkerReport(dispatchId)) {
    return false
  }
  const woken: [string, string][] = []
  let sent: boolean
  try {
    // The report and the worker's reporting state commit together.
    sent = runLifecycleWriteTransaction(db.db, 'worker_stop_report', () => {
      const inMail =
        target.kind === 'local'
          ? mailWorkerReport(db, target.dispatch, stop, { id, subject, payload }, deps, woken)
          : relayWorkerReport(db, target.attachment, stop, { id, subject, payload }, deps)
      if (inMail) {
        stored()
      }
      return inMail
    })
  } catch (error) {
    console.warn('[orchestration] failed to send a worker stop report', dispatchId, error)
    return false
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
          taskReady: db.getTask(dispatch.task_id)?.status === 'ready',
          coordinatorApprovals: deps.coordinatorApprovals?.() === true
        })
      }),
      payload: { taskId: dispatch.task_id, ...payload },
      ...(stop.requestError?.autoContinued ? { notice: true as const } : {})
    },
    (handle, type) => woken.push([handle, type])
  )
  return db.getMessageById(id) !== undefined
}

/** The Run home imports relayed worker mail into the coordinator's Run and wakes it. The queued
 *  item outlives a crash, and the stable id makes a repeat a no-op here and at the home. */
function relayWorkerReport(
  db: OrchestrationDb,
  attachment: Pick<RemoteDispatchAttachmentRow, 'dispatch_id' | 'task_id'>,
  stop: WorkerTurnStop,
  { id, subject, payload }: WorkerReportMail,
  deps: WorkerTurnStopReportDeps
): true {
  const body = describeStop(stop, {
    task: attachment.task_id,
    taskId: attachment.task_id,
    dispatchId: attachment.dispatch_id,
    coordinatorApprovals: deps.coordinatorApprovals?.() === true
  })
  return relayWorkerMail(db, attachment, {
    id,
    from: stop.from,
    subject,
    body,
    payload,
    ...(stop.requestError?.autoContinued ? { notice: true as const } : {})
  })
}

/** Queues worker mail for its Run home, which imports it into the coordinator's Run and wakes it. */
export function relayWorkerMail(
  db: OrchestrationDb,
  attachment: Pick<RemoteDispatchAttachmentRow, 'dispatch_id' | 'task_id'>,
  mail: WorkerReportMail & { from: string; body: string; notice?: true }
): true {
  db.enqueueFederationRelay({
    dispatchId: attachment.dispatch_id,
    direction: 'to_home',
    kind: 'escalation',
    messageId: mail.id,
    payload: stringifyRedactedPayload({
      from: mail.from,
      subject: mail.subject,
      body: mail.body,
      type: mail.notice ? 'status' : 'escalation',
      priority: mail.notice ? 'normal' : 'high',
      threadId: null,
      // Relayed payloads travel as strings, as a worker's own `send` relays them.
      payload: stringifyRedactedPayload({ taskId: attachment.task_id, ...mail.payload })
    })
  })
  return true
}

const FAILED_LEAD_FENCE_PREFIX = 'failed-lead:'

/** Names a lead turn that failed under live children by its end: a restart that remints the process id,
 *  a prompt in between, or the later all-clear is the same failure, under one stable report id. */
export function failedLeadTurnFence(since: number): string {
  return `${FAILED_LEAD_FENCE_PREFIX}${since}`
}

export function isFailedLeadTurnFence(fence: string | null): fence is string {
  return fence?.startsWith(FAILED_LEAD_FENCE_PREFIX) === true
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
  closed: { from: string; approval: WorkerApprovalPayload },
  deps: Pick<WorkerTurnStopReportDeps, 'notify'>,
  /** Names how an already-closed prompt closed: its card's receipt changes, the coordinator is not woken. */
  refines = false
): void {
  const { approval } = closed
  const status = db.getDispatchContextById(dispatch.id)?.status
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
      ...(approval.outcome?.by === 'terminal-only' ? {} : { notice: true as const })
    },
    refines ? () => {} : deps.notify
  )
}
