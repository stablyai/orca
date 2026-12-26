import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationPartyIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import {
  assertDispatchMailboxDeliverable,
  resolveRunBoundDispatchRecipient,
  type SendRecipientWarning
} from './recipient-routing'
import {
  assertFollowUpForItem,
  startWorkerFollowUp,
  workingWorkerIsOnItem,
  type FollowUpContext,
  type WorkerFollowUpOutcome,
  type WorkerFollowUpPlan
} from './worker-follow-up'
import { currentImplicitReportMailbox } from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { passHeldWorkerMail } from './settled-worker-follow-through'

export type ResolvedDispatchSendTarget =
  | { kind: 'started'; receipt: Record<string, unknown> }
  | { kind: 'deliver'; dispatchId: string }

/** Resolves a local `dispatch:<id>` send: starts a follow-up for a finished worker, or returns the
 *  active Dispatch synchronously so the caller checks deliverability and inserts without awaiting. */
export function resolveLocalDispatchSendTarget(args: {
  ctx: FollowUpContext
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  addressedDispatchId: string
  from: string
  params: { subject: string; body?: string; forQuestion?: string }
  forItem: string | undefined
  /** The worker was working on `forItem` when checked: still working, it takes this as plain mail. */
  alreadyOnItem: boolean
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
}): ResolvedDispatchSendTarget | Promise<ResolvedDispatchSendTarget> {
  const { ctx, runtime, db, from, params, forItem, addressedDispatchId } = args
  const plan = args.planFollowUp(addressedDispatchId)
  const followUpOnlyItem = args.alreadyOnItem ? undefined : forItem
  assertFollowUpForItem(followUpOnlyItem, plan?.kind === 'start')
  // Only a settled worker awaits; mail to a working one stays synchronous until it is inserted.
  if (plan?.kind === 'start') {
    return finishStartedFollowUp(
      runtime,
      db,
      followUpOnlyItem,
      startWorkerFollowUp({
        ctx,
        db,
        plan,
        from,
        message: params,
        forItem,
        forQuestion: params.forQuestion
      })
    )
  }
  return { kind: 'deliver', dispatchId: plan?.dispatchId ?? addressedDispatchId }
}

type LocalDispatchDelivery =
  | { kind: 'started'; receipt: Record<string, unknown> }
  | {
      kind: 'deliver'
      dispatchId: string
      to: string
      runId: string
      warnings: SendRecipientWarning[]
    }

function deliverResolvedLocalDispatch(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  resolved: ResolvedDispatchSendTarget,
  sender: OrchestrationPartyIdentity,
  explicitRunId?: string
): LocalDispatchDelivery {
  if (resolved.kind === 'started') {
    return resolved
  }
  const deliverable = resolveDeliverableLocalDispatch(
    runtime,
    db,
    resolved.dispatchId,
    sender,
    explicitRunId
  )
  return { kind: 'deliver', dispatchId: resolved.dispatchId, ...deliverable }
}

/** `--item` reads can throw after a live creator settled; omitted mail then belongs on the Run. */
export async function alreadyOnItemForLocalSend(args: {
  ctx: FollowUpContext
  db: OrchestrationDb
  addressedDispatchId: string
  forItem: string | undefined
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
  implicitRecipient: boolean
  reporting: { creator_dispatch_id: string | null; run_id: string } | undefined
  to: string
}): Promise<{ alreadyOnItem: boolean; to: string }> {
  let alreadyOnItem = false
  let to = args.to
  try {
    alreadyOnItem =
      args.forItem !== undefined &&
      (await workingWorkerIsOnItem({
        ctx: args.ctx,
        db: args.db,
        addressedDispatchId: args.addressedDispatchId,
        forItem: args.forItem,
        planFollowUp: args.planFollowUp
      }))
  } catch (error) {
    to = currentImplicitReportMailbox(args.db, args.reporting, to, args.implicitRecipient)
    if (!(
      error instanceof OrchestrationError &&
      error.code === 'invalid_argument' &&
      args.implicitRecipient &&
      args.reporting &&
      to === `run:${args.reporting.run_id}`
    )) {
      throw error
    }
  }
  return { alreadyOnItem, to }
}

export type LocalDispatchSendOutcome =
  | LocalDispatchDelivery
  | { kind: 'fallback-run'; to: string; runId: string }

function finishLocalDispatchSend(
  args: {
    ctx: FollowUpContext
    runtime: OrcaRuntimeService
    db: OrchestrationDb
    addressedDispatchId: string
    from: string
    params: { subject: string; body?: string; forQuestion?: string; run?: string }
    forItem: string | undefined
    planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
    sender: OrchestrationPartyIdentity
    implicitRecipient: boolean
    reporting: { creator_dispatch_id: string | null; run_id: string } | undefined
  },
  alreadyOnItem: boolean,
  to: string
): LocalDispatchSendOutcome | Promise<LocalDispatchSendOutcome> {
  to = currentImplicitReportMailbox(args.db, args.reporting, to, args.implicitRecipient)
  if (args.implicitRecipient && args.reporting && to === `run:${args.reporting.run_id}`) {
    return { kind: 'fallback-run', to, runId: args.reporting.run_id }
  }
  return completeLocalDispatchSend({ ...args, alreadyOnItem })
}

/** Keeps the no-`--item` Dispatch send synchronous unless follow-up start returns a Promise. */
export function deliverLocalDispatchSend(args: {
  ctx: FollowUpContext
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  addressedDispatchId: string
  from: string
  params: { subject: string; body?: string; forQuestion?: string; run?: string }
  forItem: string | undefined
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
  sender: OrchestrationPartyIdentity
  implicitRecipient: boolean
  reporting: { creator_dispatch_id: string | null; run_id: string } | undefined
  to: string
}): LocalDispatchSendOutcome | Promise<LocalDispatchSendOutcome> {
  if (args.forItem !== undefined) {
    return alreadyOnItemForLocalSend(args).then(({ alreadyOnItem, to }) =>
      finishLocalDispatchSend(args, alreadyOnItem, to)
    )
  }
  return finishLocalDispatchSend(args, false, args.to)
}

/** Starts a finished worker follow-up or validates the live Dispatch mailbox after `--item` checks. */
export function completeLocalDispatchSend(args: {
  ctx: FollowUpContext
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  addressedDispatchId: string
  from: string
  params: { subject: string; body?: string; forQuestion?: string; run?: string }
  forItem: string | undefined
  alreadyOnItem: boolean
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
  sender: OrchestrationPartyIdentity
}): LocalDispatchDelivery | Promise<LocalDispatchDelivery> {
  const target = resolveLocalDispatchSendTarget(args)
  if (target instanceof Promise) {
    return target.then((resolved) =>
      deliverResolvedLocalDispatch(args.runtime, args.db, resolved, args.sender, args.params.run)
    )
  }
  return deliverResolvedLocalDispatch(args.runtime, args.db, target, args.sender, args.params.run)
}

/** Validates an active local Dispatch mailbox and resolves any nested-coordinator Run redirect. */
export function resolveDeliverableLocalDispatch(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  sender: OrchestrationPartyIdentity,
  explicitRunId?: string
): { to: string; runId: string; warnings: SendRecipientWarning[] } {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch) {
    throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
  }
  assertDispatchMailboxDeliverable(runtime, db, dispatchId)
  const runBound = resolveRunBoundDispatchRecipient(runtime, db, dispatchId, explicitRunId)
  const warnings = pendingAskWarnings(db, dispatchId, sender)
  return runBound
    ? { to: runBound.to, runId: runBound.runId, warnings: [runBound.warning, ...warnings] }
    : { to: `dispatch:${dispatchId}`, runId: dispatch.run_id, warnings }
}

/** `send` never answers a question, so its success receipt must not read as an answer. */
function pendingAskWarnings(
  db: OrchestrationDb,
  dispatchId: string,
  sender: OrchestrationPartyIdentity
): SendRecipientWarning[] {
  const questionIds = db.questions.listPendingQuestionIdsForDispatch(dispatchId)
  // A helper reporting to its creator cannot answer the creator's question.
  if (
    questionIds.length === 0 ||
    db.dispatchLookup.getActiveDispatchForIdentity(sender.address, sender.paneKey ?? undefined)
      ?.creator_dispatch_id === dispatchId
  ) {
    return []
  }
  return questionIds.map((questionId) => ({
    code: 'pending_ask',
    recipient: `dispatch:${dispatchId}`,
    message: `Dispatch ${dispatchId} still has question ${questionId} open; this message does not answer it. Its coordinator or creator Dispatch can answer it with orchestration reply --id ${questionId} --body <text>.`
  }))
}

async function finishStartedFollowUp(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  followUpOnlyItem: string | undefined,
  pending: Promise<WorkerFollowUpOutcome>
): Promise<ResolvedDispatchSendTarget> {
  const followUp = await pending
  assertFollowUpForItem(followUpOnlyItem, followUp.kind === 'started')
  // The mail started the worker's next turn itself, so nothing holds it; `next` stays last.
  if (followUp.kind === 'started') {
    if (typeof followUp.receipt.dispatchId === 'string') {
      passHeldWorkerMail(runtime, db, followUp.receipt.dispatchId)
    }
    return { kind: 'started', receipt: followUp.receipt }
  }
  return { kind: 'deliver', dispatchId: followUp.dispatchId }
}
