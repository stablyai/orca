import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  assertDispatchMailboxDeliverable,
  resolveRunBoundDispatchRecipient,
  type SendRecipientWarning
} from './recipient-routing'
import {
  assertFollowUpForItem,
  startWorkerFollowUp,
  type FollowUpContext,
  type WorkerFollowUpPlan
} from './worker-follow-up'
import { passHeldWorkerMail } from './settled-worker-follow-through'

export type ResolvedDispatchSendTarget =
  | { kind: 'started'; receipt: Record<string, unknown> }
  | {
      kind: 'deliver'
      dispatchId: string
      to: string
      runId?: string
      warning?: SendRecipientWarning
    }

/** Resolves a local `dispatch:<id>` send: starts a follow-up for a finished worker, or validates
 *  the active Dispatch mailbox (following lineage steers and nested-coordinator Run redirects). */
export async function resolveLocalDispatchSendTarget(args: {
  ctx: FollowUpContext
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  addressedDispatchId: string
  from: string
  params: { subject: string; body?: string; run?: string; forQuestion?: string }
  forItem: string | undefined
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
}): Promise<ResolvedDispatchSendTarget> {
  const { ctx, runtime, db, from, params, forItem } = args
  let dispatchId = args.addressedDispatchId
  const plan = args.planFollowUp(dispatchId)
  assertFollowUpForItem(forItem, plan?.kind === 'start')
  // Only a settled worker awaits; mail to a working one stays synchronous until it is inserted.
  const followUp =
    plan?.kind === 'start'
      ? await startWorkerFollowUp({
          ctx,
          db,
          plan,
          from,
          message: params,
          forItem,
          forQuestion: params.forQuestion
        })
      : plan
  assertFollowUpForItem(forItem, followUp?.kind === 'started')
  // The mail started the worker's next turn itself, so nothing holds it; `next` stays last.
  if (followUp?.kind === 'started') {
    if (typeof followUp.receipt.dispatchId === 'string') {
      passHeldWorkerMail(runtime, db, followUp.receipt.dispatchId)
    }
    return { kind: 'started', receipt: followUp.receipt }
  }
  if (followUp) {
    dispatchId = followUp.dispatchId
  }
  assertDispatchMailboxDeliverable(runtime, db, dispatchId)
  const runBound = resolveRunBoundDispatchRecipient(runtime, db, dispatchId, params.run)
  return {
    kind: 'deliver',
    dispatchId,
    to: runBound?.to ?? `dispatch:${dispatchId}`,
    ...(runBound ? { runId: runBound.runId, warning: runBound.warning } : {})
  }
}
