import type { BotItemRecord } from '../../../../../bots/bot-items-schema'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  assertDispatchMailboxDeliverable,
  resolveRunBoundDispatchRecipient,
  type SendRecipientWarning
} from './recipient-routing'
import {
  startWorkerFollowUp,
  type FollowUpContext,
  type WorkerFollowUpOutcome,
  type WorkerFollowUpPlan
} from './worker-follow-up'
import { passHeldWorkerMail } from './settled-worker-follow-through'
import { resolveItemOfRunningWorker } from './send-item-running-worker'

export type ResolvedDispatchSendTarget =
  | { kind: 'started'; receipt: Record<string, unknown> }
  /** `item`: the item a working worker's mail was sent for, to record the send on. */
  | { kind: 'deliver'; dispatchId: string; item?: BotItemRecord }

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
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
}): ResolvedDispatchSendTarget | Promise<ResolvedDispatchSendTarget> {
  const { ctx, runtime, db, from, params, forItem, addressedDispatchId } = args
  const plan = args.planFollowUp(addressedDispatchId)
  // Only a settled worker awaits; mail to a working one stays synchronous until it is inserted,
  // unless `--item` makes it check the worker's link first.
  if (plan?.kind === 'start') {
    return finishStartedFollowUp(
      runtime,
      db,
      forItem,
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
  const dispatchId = plan?.dispatchId ?? addressedDispatchId
  if (forItem !== undefined) {
    // A working worker takes the mail as usual; `--item` must name an item it already works for.
    return resolveItemOfRunningWorker(runtime, db, dispatchId, forItem).then((item) => {
      // Settled during the lookup: start the follow-up, or deliver to the successor that took the worker.
      const replanned = args.planFollowUp(dispatchId)
      if (replanned?.kind === 'start') {
        return resolveLocalDispatchSendTarget({ ...args, addressedDispatchId: dispatchId })
      }
      if (replanned?.kind === 'steer' && replanned.dispatchId !== dispatchId) {
        return resolveLocalDispatchSendTarget({
          ...args,
          addressedDispatchId: replanned.dispatchId
        })
      }
      return { kind: 'deliver' as const, dispatchId, item }
    })
  }
  return { kind: 'deliver', dispatchId }
}

/** Validates an active local Dispatch mailbox and resolves any nested-coordinator Run redirect. */
export function resolveDeliverableLocalDispatch(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  explicitRunId?: string
): { to: string; runId?: string; warning?: SendRecipientWarning } {
  assertDispatchMailboxDeliverable(runtime, db, dispatchId)
  const runBound = resolveRunBoundDispatchRecipient(runtime, db, dispatchId, explicitRunId)
  return runBound
    ? { to: runBound.to, runId: runBound.runId, warning: runBound.warning }
    : { to: `dispatch:${dispatchId}` }
}

async function finishStartedFollowUp(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  forItem: string | undefined,
  pending: Promise<WorkerFollowUpOutcome>
): Promise<ResolvedDispatchSendTarget> {
  const followUp = await pending
  // The mail started the worker's next turn itself, so nothing holds it; `next` stays last.
  if (followUp.kind === 'started') {
    if (typeof followUp.receipt.dispatchId === 'string') {
      passHeldWorkerMail(runtime, db, followUp.receipt.dispatchId)
    }
    return { kind: 'started', receipt: followUp.receipt }
  }
  // A racing send claimed the worker first: this mail steers it, as for any working worker.
  return forItem === undefined
    ? { kind: 'deliver', dispatchId: followUp.dispatchId }
    : resolveItemOfRunningWorker(runtime, db, followUp.dispatchId, forItem).then((item) => ({
        kind: 'deliver',
        dispatchId: followUp.dispatchId,
        item
      }))
}
