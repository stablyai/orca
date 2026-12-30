import { errorMessage } from '../../../../../../shared/errors/error-message'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  clearFollowUpMail,
  markUnreadFollowUpMail,
  getFollowUpDispatch,
  hasNewUnreadFollowUpMail,
  listDispatchesWithFollowUpMail,
  receivesMailWhole
} from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { FOLLOW_UP_MESSAGE_TYPES } from '../../../../orchestration/db/dispatch-context/worker-follow-up-plan'
import { createHash } from 'node:crypto'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { followUpSender, oldestMailSender } from './follow-up-sender'
import { escalateWorkerFailure } from '../../../../orchestration/workers/reports/worker-failure-escalation'
import { bounceStoppedWorkerUnreadMail } from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { armRestoredHeldDispatchMail } from './send-delivery-hold'
import { dispatchReportMailbox } from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import {
  planWorkerFollowUp,
  startWorkerFollowUp,
  type WorkerFollowUpOutcome
} from './worker-follow-up'
import { captureReportedWorkerResumeSession } from '../worker/follow-up/worker-resume-session-capture'
import { reportedWorkerOutcome } from '../worker/start/worker-start-receipt'
import { afterWorkerStartWait } from '../worker/start/readiness/worker-start-waits'
import { isEndedByStop } from '../../../../orchestration/db/worker-dispatch/worker-stop-turn-proof'
import { failedWorkerChatAttachment } from '../../../../orchestration/db/worker-dispatch/restart-cut-worker-start'

/** After a report settles (or replays): save the worker's conversation, then continue mail it never read. */
export function followThroughWorkerReport(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string | undefined
): void {
  if (!dispatchId) {
    return
  }
  captureReportedWorkerResumeSession(runtime.parts.workers, db, dispatchId)
  continueUnreadWorkerMail(runtime, db, dispatchId)
}

/** Mail the worker never read before it reported is not lost: it goes to the worker's newer Dispatch,
 *  or becomes one, as a send after the report would. Its report marked it, so a restart resumes this. */
export function continueUnreadWorkerMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): void {
  void continueUnreadMail(runtime, db, dispatchId).catch((error: unknown) => {
    console.warn('[orchestration] unread worker mail was not continued', dispatchId, error)
  })
}

// The Task only points at the mail, which the follow-up's mailbox holds however much there is.
const FOLLOW_UP_TASK = {
  subject: 'New messages',
  body: 'You have new orchestration messages. Read them with the `check` command above, then continue.'
}

// A chat is handed each message whole right after this Task, one at a time.
const CHAT_FOLLOW_UP_TASK = {
  subject: 'New messages',
  body: 'You have new orchestration messages. They arrive next, one at a time; act on each.'
}

function unreadFollowUpMail(db: OrchestrationDb, dispatchId: string) {
  return db.inbox.getUnreadMessages(`dispatch:${dispatchId}`, [...FOLLOW_UP_MESSAGE_TYPES])
}

async function continueUnreadMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): Promise<void> {
  const unread = unreadFollowUpMail(db, dispatchId)
  const first = unread.at(0)
  if (!first) {
    return clearFollowUpMail(db, dispatchId)
  }
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (worker && isEndedByStop(worker)) {
    bounceStoppedWorkerUnreadMail(runtime.parts.mail, db, dispatchId)
    return
  }
  if (
    worker?.runtime_epoch &&
    worker.runtime_epoch !== runtime.parts.host.getRuntimeId() &&
    (worker.state === 'starting' || failedWorkerChatAttachment(worker))
  ) {
    if (worker.agent_terminal_handle) {
      // Its agent may still run, so only the coordinator can tell whether to retry.
      noticeUnreadMailNotContinued(
        runtime,
        db,
        dispatchId,
        'Orca restarted while its follow-up was starting'
      )
      return
    }
    // Interrupted before it placed an agent, so nothing runs and the start can be retried.
    const reason = 'Orca restarted before this follow-up started.'
    db.workerDispatches.failWorkerStart(dispatchId, worker.stage, reason)
  }
  if (custodyOf(db, dispatchId) === 'reported' && !hasNewUnreadFollowUpMail(db, dispatchId)) {
    // Kept marked, so the coordinator's next send carries it; another short Task would only repeat this one.
    noticeUnreadMailNotContinued(
      runtime,
      db,
      dispatchId,
      'its follow-up reported without reading the mail it was started for'
    )
    return
  }
  let plan: ReturnType<typeof planWorkerFollowUp> = undefined
  let outcome: WorkerFollowUpOutcome | undefined
  try {
    plan = planWorkerFollowUp(db, dispatchId, first.type)
    if (plan?.kind === 'start') {
      const startPlan = plan
      const startAs = (sender: ReturnType<typeof followUpSender>) =>
        startWorkerFollowUp({
          ctx: { runtime, orchestrationCaller: sender.caller },
          db,
          plan: startPlan,
          from: sender.from,
          message: receivesMailWhole(startPlan.latest.assignee_handle)
            ? CHAT_FOLLOW_UP_TASK
            : FOLLOW_UP_TASK,
          takesMailOf: dispatchId,
          answersDispatch: sender.answersDispatch
        })
      const sender = followUpSender(db, unread, plan.latest.id)
      outcome = await startAs(sender).catch((error: unknown) => {
        // The refused answer started nothing, so the oldest mail's own sender may still continue the worker.
        if (sender.answersDispatch && refusedWithoutEffects(error)) {
          return startAs(oldestMailSender(db, unread))
        }
        throw error
      })
    } else {
      outcome = plan
    }
    if (outcome?.kind === 'steer') {
      // As one started for this mail would, the one that takes it goes on for whom its worker worked.
      const people = db.dispatchBriefs.workersActedFor(dispatchId)
      db.dispatchBriefs.joinDispatchActsFor(outcome.dispatchId, people, true)
    }
  } catch (error) {
    const claimed = plan?.kind === 'start' ? getFollowUpDispatch(db, plan.latest.id) : undefined
    if (!claimed && unreadFollowUpMail(db, dispatchId).length === 0) {
      // The worker read it meanwhile, as with `ask --resume`; the next pass clears the mark.
      return
    }
    // The mail stays unread and marked, so the next start, report replay or send retries it.
    noticeUnreadMailNotContinued(runtime, db, dispatchId, errorMessage(error))
    if (claimed) {
      markUnreadFollowUpMail(db, claimed.id)
    }
    return
  }
  const startedId = outcome?.kind === 'started' ? outcome.receipt.dispatchId : undefined
  const followUpId = outcome?.kind === 'steer' ? outcome.dispatchId : startedId
  if (typeof followUpId !== 'string') {
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    if (dispatch && !plan && !['pending', 'dispatched'].includes(dispatch.status)) {
      const reason = 'Orca did not start it, so message its chat or terminal directly'
      noticeUnreadMailNotContinued(runtime, db, dispatchId, reason)
    }
    return
  }
  if (outcome?.kind === 'started' && custodyOf(db, followUpId) === 'failed') {
    // The mail it took stays unread on it, marked below, for the next send.
    const worker = db.workerDispatches.getWorkerDispatch(followUpId)
    noticeUnreadMailNotContinued(
      runtime,
      db,
      dispatchId,
      worker?.last_error ?? worker?.state ?? 'unknown'
    )
  }
  passHeldWorkerMail(runtime, db, followUpId)
}

/** Whether a follow-up took over its worker: ready or already reported, failed, or still starting. */
function custodyOf(
  db: OrchestrationDb,
  dispatchId: string
): 'ready' | 'reported' | 'starting' | 'failed' {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (reportedWorkerOutcome(worker)) {
    return 'reported'
  }
  return worker?.state === 'ready' || worker?.state === 'starting' ? worker.state : 'failed'
}

/** Mail held anywhere in a worker's lineage follows its newest follow-up: delivered once that one is ready or
 *  has reported, kept unread on it with one notice when its start failed (so the next send takes it). */
export function passHeldWorkerMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  followUpId: string
): void {
  // The follow-up's claim and the moves below re-address mail a chat may still hold as a card: the
  // lineage's mailboxes are the only ones whose cards can go stale.
  const seen = new Set([followUpId])
  for (
    let source = db.dispatches.getDispatchContextById(followUpId)?.follow_up_of_dispatch_id;
    source && !seen.has(source);
    source = db.dispatches.getDispatchContextById(source)?.follow_up_of_dispatch_id
  ) {
    seen.add(source)
  }
  const lineageMailboxes = [...seen].map((id) => `dispatch:${id}`)
  const custody = custodyOf(db, followUpId)
  if (custody === 'starting') {
    runtime.parts.mail.withdrawStaleChatMail(lineageMailboxes)
    // A start still waiting on its agent settles later, in the background: pass the mail on then.
    afterWorkerStartWait(followUpId, 'held-mail', () => passHeldWorkerMail(runtime, db, followUpId))
    return
  }
  const worker = db.workerDispatches.getWorkerDispatch(followUpId)
  for (const source of [...seen].slice(1)) {
    const first = db.dispatches.getDispatchContextById(source)?.follow_up_mail_at
      ? unreadFollowUpMail(db, source).at(0)
      : undefined
    if (first) {
      if (custody === 'failed') {
        const reason = worker?.last_error ?? worker?.state ?? 'unknown'
        noticeUnreadMailNotContinued(runtime, db, source, reason)
      }
      let page
      do {
        page = db.directMail.routeUnreadDirectMessagesToDispatchMailbox(
          followUpId,
          first.run_id,
          `dispatch:${source}`,
          undefined,
          true
        )
        for (const type of custody === 'failed' ? [] : page.types) {
          runtime.parts.mail.notifyMessageArrived(`dispatch:${followUpId}`, type)
        }
      } while (page.hasMore)
    }
    clearFollowUpMail(db, source)
  }
  if (custody === 'ready') {
    // A working worker's own report marks whatever it leaves unread.
    clearFollowUpMail(db, followUpId)
  } else {
    // A follow-up that already finished holds this mail as any finished worker does.
    markUnreadFollowUpMail(db, followUpId)
  }
  runtime.parts.mail.withdrawStaleChatMail(lineageMailboxes)
  if (custody === 'ready') {
    // Its Task is in: a chat's moved mail follows it, each message whole.
    runtime.parts.mail.deliverPendingMessagesForHandle(`dispatch:${followUpId}`)
  }
  if (custody === 'reported') {
    continueUnreadWorkerMail(runtime, db, followUpId)
  }
}

/** Nothing is lost silently: the coordinator hears that its mail did not reach the worker, once per batch. */
function noticeUnreadMailNotContinued(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  reason: string
): void {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return
  }
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id: `msg_followup_${createHash('sha256')
        .update(JSON.stringify([dispatchId, dispatch.follow_up_mail_at]))
        .digest('hex')
        .slice(0, 24)}`,
      from: `dispatch:${dispatchId}`,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) => ({
        subject: 'Mail did not reach the finished worker',
        body: `Orca could not continue the worker of ${task} with the mail it had not read before reporting: ${reason}. The mail is kept for your next send to dispatch:${dispatchId}.`
      }),
      payload: { dispatchId, reason }
    },
    (handle, type) => runtime.parts.mail.notifyMessageArrived(handle, type)
  )
}

/** The Dispatch a worker_done receipt settled. */
export function settledDispatchId(receipt: unknown): string | undefined {
  if (!receipt || typeof receipt !== 'object' || !('lifecycle' in receipt)) {
    return undefined
  }
  const { lifecycle } = receipt
  return lifecycle &&
    typeof lifecycle === 'object' &&
    'dispatchId' in lifecycle &&
    typeof lifecycle.dispatchId === 'string'
    ? lifecycle.dispatchId
    : undefined
}

/** After the open returns, so continuing a worker can use the database it is opening. */
export function continueRestoredWorkerMailSoon(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  isCurrent: () => boolean
): void {
  setTimeout(() => {
    if (isCurrent()) {
      continueAllUnreadWorkerMail(runtime, db)
    }
  }, 0).unref?.()
}

/** At startup: continue what a restart interrupted between a report and its follow-up. */
export function continueAllUnreadWorkerMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb
): void {
  try {
    for (const dispatchId of listDispatchesWithFollowUpMail(db)) {
      continueUnreadWorkerMail(runtime, db, dispatchId)
    }
    armRestoredHeldDispatchMail(runtime, db)
  } catch (error) {
    // A database closed before this ran (shutdown, tests) has nothing left to continue.
    console.warn('[orchestration] restored worker mail was not scanned', error)
  }
}

function refusedWithoutEffects(error: unknown): boolean {
  return (
    error instanceof OrchestrationError &&
    error.code === 'consumer_fenced' &&
    !(
      typeof error.data === 'object' &&
      error.data !== null &&
      'effectsApplied' in error.data &&
      error.data.effectsApplied === true
    )
  )
}
