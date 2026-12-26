// A worker turn that ended on a provider failure its own retries could not recover: the attempt is over.
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { clearedInto } from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from '../../db/dispatch-context/dispatch-circuit-breaker'
import {
  encodeTurnFailureResult,
  PROVIDER_TURN_FAILURE_KINDS
} from '../../db/dispatch-context/dispatch-worker-result'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { workerReportObservation } from '../reports/worker-report-observation'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { isWorkerStateIn, SETTLEABLE_WORKER_STATES } from '../reports/worker-report-admission'
import { chatWorkerErrorEscalationId } from './chat-worker-error-words'
import { describeStop } from './worker-turn-stop-wording'
import { hasRelayedWorkerReport } from '../../db/worker-presence/worker-presence-store'
import { remoteQuotaRetryDedupe, type QuotaRetry } from './chat-request-error-read'
import { observeWorker } from './worker-presence-report'
import { stringifyRedactedPayload } from '../../terminal-authority/views/worker-terminal-redaction'
import {
  readStructuredAgentSessionRecord,
  resolveStructuredWorkerIdentityForSession
} from '../../terminal-authority/structured-sessions/structured-worker-authority'
import {
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerRequestError,
  type WorkerTurnStop,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

export type WorkerTurnFailure = {
  from: string
  turnKey: string
  requestError: WorkerRequestError
  startFailed?: boolean
}
export type TurnFailureSettlement = 'settled' | 'refused' | 'failed'
const SUBJECT = 'Worker failed on an error'
class NotSettled extends Error {}

export function endsWorkerAttempt(error: Pick<WorkerRequestError, 'kind'>): boolean {
  return PROVIDER_TURN_FAILURE_KINDS.has(error.kind)
}

export function turnFailureReportId(dispatchId: string, turnKey: string): string {
  return stopReportId(dispatchId, `turn-failed:${turnKey}`)
}

export function chatWorkerRemoteAttachment(sessionId: string, db: OrchestrationDb) {
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const attachment =
    worker?.paneKey && db.remoteStops.findActiveRemoteAttachmentForPane(worker.paneKey)
  return worker && attachment
    ? { target: { kind: 'remote' as const, attachment }, worker: worker.handle }
    : null
}

/** Settle a failed turn or undelivered task only while its attempt is current in journal order. */
export async function settleCurrentChatWorkerTurn(
  db: OrchestrationDb,
  request: StructuredAgentSessionRequestFailure,
  failure: WorkerTurnFailure,
  deps: WorkerTurnStopReportDeps,
  currentTarget: () => WorkerTurnStopDispatch | undefined,
  reportRest: (target: WorkerTurnStopDispatch) => void
): Promise<void> {
  const { sessionId, turn } = request
  if (!turn || turn.superseded.aborted) {
    return
  }
  await turn.runIfCurrent(() => {
    const record = deps.getDb() === db ? readStructuredAgentSessionRecord(sessionId) : null
    const current =
      deps.getDb() === db && !(record && clearedInto(record)) ? currentTarget() : undefined
    const undeliveredId = request.undeliveredTaskDispatchId
    if (!current || (undeliveredId && undeliveredId !== workerTurnStopDispatchId(current))) {
      return
    }
    // A start call still waiting on this task message settles it itself; a plain dispatch has no row to show it stopped waiting.
    const startOwnsFailure =
      undeliveredId !== undefined &&
      current.kind === 'local' &&
      (db.workerDispatches.getWorkerDispatch(undeliveredId)?.state ?? 'starting') === 'starting'
    if (
      startOwnsFailure ||
      (!undeliveredId && !endsWorkerAttempt(failure.requestError)) ||
      settleFailedWorkerTurn(
        db,
        current,
        { ...failure, startFailed: undeliveredId !== undefined },
        deps
      ) === 'refused'
    ) {
      reportRest(current)
    }
  })
}

export async function settleRemoteChatWorkerTurnFailure(
  db: OrchestrationDb,
  request: StructuredAgentSessionRequestFailure,
  remote: { target: WorkerTurnStopDispatch; worker: string },
  turnFailure: { turnKey: string; requestError: WorkerRequestError },
  deps: WorkerTurnStopReportDeps,
  movedOn: () => boolean,
  retry?: QuotaRetry
): Promise<void> {
  const dispatchId = workerTurnStopDispatchId(remote.target)
  const quota = turnFailure.requestError.kind === 'usageLimitReached'
  const rest = {
    from: remote.worker,
    reason: 'errored' as const,
    lastOutput: undefined,
    requestError: turnFailure.requestError
  }
  await settleCurrentChatWorkerTurn(
    db,
    request,
    { ...turnFailure, from: remote.worker },
    deps,
    () => {
      const w = chatWorkerRemoteAttachment(request.sessionId, db)
      return w?.worker === remote.worker &&
        workerTurnStopDispatchId(w.target) === dispatchId &&
        (!quota || (!movedOn() && !db.relayReports.hasPendingFederatedWorkerReport(dispatchId)))
        ? w.target
        : undefined
    },
    (target) =>
      observeWorker(
        db,
        target,
        {
          presence: 'at-rest',
          fence: `request:${request.sessionId}:${request.kind}:${request.id}`,
          legacyStopKey: `request:${request.kind}:${request.id}`,
          rest,
          legacyReportId: quota ? chatWorkerErrorEscalationId(dispatchId, request) : undefined,
          unreported: remoteQuotaRetryDedupe(db, dispatchId, rest.from, retry)
        },
        deps
      )
  )
}

/** Settles the exact attempt as failed and mails its coordinator in one write, independent of presence. */
export function settleFailedWorkerTurn(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  failure: WorkerTurnFailure,
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'isChatMailbox' | 'coordinatorApprovals'>
): TurnFailureSettlement {
  const dispatchId = workerTurnStopDispatchId(target)
  const id = turnFailureReportId(dispatchId, failure.turnKey)
  const startFailures =
    failure.startFailed && target.kind === 'local' ? target.dispatch.failure_count + 1 : 0
  const settledAs = startFailures >= DISPATCH_CIRCUIT_BREAK_FAILURES ? 'circuit_broken' : 'failed'
  const stop: WorkerTurnStop = {
    from: failure.from,
    reason: 'errored',
    lastOutput: undefined,
    requestError: failure.requestError,
    settled: settledAs
  }
  try {
    const settled =
      target.kind === 'local'
        ? settleLocalAttempt(
            db,
            target.dispatch.id,
            stop,
            id,
            deps,
            startFailures ? { status: settledAs, reason: failure.requestError.text } : undefined
          )
        : relayRemoteAttempt(db, dispatchId, stop, id)
    return settled ? 'settled' : 'refused'
  } catch (error) {
    if (error instanceof NotSettled) {
      return 'refused'
    }
    console.warn('[orchestration] settling a failed worker turn failed', dispatchId, error)
    return error instanceof OrchestrationError ? 'refused' : 'failed'
  }
}

function settleLocalAttempt(
  db: OrchestrationDb,
  dispatchId: string,
  stop: WorkerTurnStop,
  id: string,
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'isChatMailbox' | 'coordinatorApprovals'>,
  startFailure: { status: 'failed' | 'circuit_broken'; reason: string } | undefined
): boolean {
  if (db.inbox.getMessageById(id)) {
    return true
  }
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (
    !dispatch ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    db.workerStops.isWorkerStopRequested(dispatchId) ||
    db.dispatchLookup.hasOpenHelperDispatch(dispatchId)
  ) {
    return false
  }
  const woken: [string, string][] = []
  const failedAt = new Date().toISOString()
  runLifecycleWriteTransaction(db.db, 'worker_turn_failure', () => {
    if (db.inbox.getMessageById(id)) {
      return
    }
    const owningRun = db.runs.getRun(dispatch.run_id)
    const mailbox = dispatchReportMailbox(db, dispatch)
    const hasRecipient = Boolean(
      owningRun && owningRun.legacy !== 1
        ? mailbox
        : db.coordinatorRuns.getActiveCoordinatorRun()?.coordinator_handle
    )
    const message = escalateWorkerFailure(
      db,
      dispatch,
      {
        id,
        from: stop.from,
        mailbox: () => mailbox,
        describe: (task) => ({
          subject: SUBJECT,
          body: describeStop(stop, {
            task,
            taskId: dispatch.task_id,
            dispatchId,
            chatCoordinator: deps.isChatMailbox?.(mailbox) === true,
            taskReady: false,
            coordinatorApprovals: deps.coordinatorApprovals?.() === true
          })
        }),
        payload: {
          taskId: dispatch.task_id,
          dispatchId,
          handle: stop.from,
          ...stop.requestError?.facts,
          outcome: 'failed',
          failedAt
        }
      },
      (handle, type) => woken.push([handle, type])
    )
    if (!message) {
      throw hasRecipient ? new Error('Failed to insert failure escalation') : new NotSettled()
    }
    const settlement = db.workerReports.settleWorkerReportInTransaction({
      taskId: dispatch.task_id,
      dispatchId,
      outcome: 'failed',
      startFailure,
      observation: workerReportObservation(message),
      result: encodeTurnFailureResult({
        outcome: 'failed',
        messageId: id,
        reportedBy: stop.from,
        subject: message.subject,
        body: message.body,
        completedBy: stop.from,
        filesModified: [],
        reportPath: null,
        completedAt: failedAt,
        ...(stop.requestError?.kind ? { failureKind: stop.requestError.kind } : {})
      })
    })
    if (settlement.action !== 'settled' || settlement.duplicate) {
      throw new NotSettled()
    }
  })
  for (const [handle, type] of woken) {
    try {
      deps.notify(handle, type, id)
    } catch (error) {
      console.warn('[orchestration] waking for a failed worker turn failed', handle, error)
    }
  }
  return true
}

function relayRemoteAttempt(
  db: OrchestrationDb,
  dispatchId: string,
  stop: WorkerTurnStop,
  id: string
): boolean {
  if (hasRelayedWorkerReport(db, dispatchId, id)) {
    return true
  }
  const attachment = db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  if (
    !attachment ||
    !isWorkerStateIn(SETTLEABLE_WORKER_STATES, attachment.state) ||
    db.workerStops.isWorkerStopRequested(dispatchId) ||
    db.dispatchLookup.hasOpenHelperDispatch(dispatchId) ||
    db.relayReports.hasPendingFederatedWorkerReport(dispatchId)
  ) {
    return false
  }
  const failedAt = new Date().toISOString()
  const body = describeStop(stop, {
    task: attachment.task_id,
    taskId: attachment.task_id,
    dispatchId,
    taskReady: false
  })
  db.relayQueue.enqueueFederationRelay({
    dispatchId: attachment.dispatch_id,
    direction: 'to_home',
    kind: 'worker_done',
    messageId: id,
    payload: stringifyRedactedPayload({
      from: stop.from,
      senderKnown: true,
      subject: SUBJECT,
      body,
      type: 'worker_done',
      priority: 'high',
      threadId: null,
      payload: stringifyRedactedPayload({
        taskId: attachment.task_id,
        dispatchId,
        handle: stop.from,
        ...stop.requestError?.facts,
        failedAt,
        outcome: 'failed'
      })
    }),
    ...(attachment.protocol_version < ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
      ? { settleRemoteOutcome: 'failed' as const }
      : {})
  })
  return true
}
