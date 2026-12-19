import type { RpcContext } from '../../../../core'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { COORDINATOR_HOST_ID } from '../../../../../../../shared/orchestration/hosts/host-registry-contract'
import { placeAttachedStart } from '../../../../../orchestration/hosts/host-attach-placement'
import { linkWorkNeeds } from '../../../../../orchestration/db/hosts/host-work-needs-store'
import { recordWorkerAttachment } from '../../../../../orchestration/db/worker-dispatch/worker-attachment-store'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { startWorker } from '../worker-start-method'

export type AttachedWorkerCaller = Pick<
  RpcContext,
  'runtime' | 'orchestrationMutation' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
> &
  Partial<Pick<RpcContext, 'caller' | 'clientKind' | 'clientCapabilities'>>

function dispatchIdOf(receipt: unknown): string | undefined {
  return typeof receipt === 'object' &&
    receipt !== null &&
    'dispatchId' in receipt &&
    typeof receipt.dispatchId === 'string'
    ? receipt.dispatchId
    : undefined
}

/**
 * An attached start (worker-start --with) for callers with no RPC request, such as a move or an
 * auto-resume re-attaching a reviewer to the moved worker: the same placement (the parent's host,
 * its room, the project's limit, reachability), the start there (here or on the paired server),
 * the home side's record of the link and the hold's release as the CLI path. requestId: the
 * caller's stable ID for this start, so a retry finds the first.
 */
export async function startAttachedWorker(
  values: Record<string, unknown>,
  ctx: AttachedWorkerCaller,
  requestId: string | undefined
): Promise<unknown> {
  const { runtime } = ctx
  const placed = await placeAttachedStart(runtime, values, ctx, requestId)
  try {
    const start = WorkerStartParams.parse(placed.values)
    const onServer = typeof start.on === 'string' && start.on !== COORDINATOR_HOST_ID
    const receipt = onServer
      ? await startRemoteOwnedWorker(runtime, start, ctx, requestId)
      : await startWorker(start, ctx)
    const dispatchId = dispatchIdOf(receipt)
    const db = runtime.getOrchestrationDb()
    if (dispatchId && placed.key) {
      linkWorkNeeds(db, placed.key, { dispatchId })
    }
    if (dispatchId && placed.attach) {
      recordWorkerAttachment(db, { ...placed.attach, dispatchId })
    }
    return receipt
  } finally {
    placed.release()
  }
}
