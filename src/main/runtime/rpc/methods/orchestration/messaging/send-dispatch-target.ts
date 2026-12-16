import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  assertDispatchMailboxDeliverable,
  resolveRunBoundDispatchRecipient,
  type SendRecipientWarning
} from './recipient-routing'
import {
  assertFollowUpForItem,
  isWorkingWorkerLinkedToItem,
  startWorkerFollowUp,
  type FollowUpContext,
  type WorkerFollowUpOutcome,
  type WorkerFollowUpPlan
} from './worker-follow-up'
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
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
}): ResolvedDispatchSendTarget | Promise<ResolvedDispatchSendTarget> {
  const { ctx, runtime, db, from, params, forItem, addressedDispatchId } = args
  const startFollowUp = (plan: Extract<WorkerFollowUpPlan, { kind: 'start' }>) =>
    finishStartedFollowUp(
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
  const plan = args.planFollowUp(addressedDispatchId)
  // Only a settled worker (or a live --item check) awaits; plain mail to a working one stays synchronous.
  if (plan?.kind === 'start') {
    return startFollowUp(plan)
  }
  const targetDispatchId = plan?.dispatchId ?? addressedDispatchId
  if (forItem !== undefined) {
    const target = db.getDispatchContextById(targetDispatchId)
    const workingLocally =
      Boolean(target && (target.status === 'pending' || target.status === 'dispatched')) &&
      !db.getFederatedDispatch(targetDispatchId)
    if (!workingLocally) {
      assertFollowUpForItem(forItem, false)
    }
    return isWorkingWorkerLinkedToItem(
      ctx,
      db,
      addressedDispatchId,
      targetDispatchId,
      forItem
    ).then((sameItem) => {
      if (!sameItem) {
        assertFollowUpForItem(forItem, false, true)
      }
      // If the worker finished while checking its item link, follow up instead of failing dispatch_inactive.
      const nextPlan = args.planFollowUp(addressedDispatchId)
      return nextPlan?.kind === 'start'
        ? startFollowUp(nextPlan)
        : { kind: 'deliver', dispatchId: nextPlan?.dispatchId ?? targetDispatchId }
    })
  }
  return { kind: 'deliver', dispatchId: targetDispatchId }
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
  assertFollowUpForItem(forItem, followUp.kind === 'started')
  // The mail started the worker's next turn itself, so nothing holds it; `next` stays last.
  if (followUp.kind === 'started') {
    if (typeof followUp.receipt.dispatchId === 'string') {
      passHeldWorkerMail(runtime, db, followUp.receipt.dispatchId)
    }
    return { kind: 'started', receipt: followUp.receipt }
  }
  return { kind: 'deliver', dispatchId: followUp.dispatchId }
}
