import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { isAutomationCoordinatorAddress } from '../../../../../../../shared/orchestration/automation-coordinator'
import { automationAwaitReports, withWorkerStartNext } from '../../receipt-next'

/** A headless automation coordinator has no workspace, so placements that use the caller's workspace refuse. */
export function assertAutomationWorkerPlacement(
  params: { from: string; terminal?: string; retryOf?: string },
  placement: string,
  caller: OrchestrationEntryCaller | undefined,
  followUp: unknown
): void {
  if (followUp || caller || !isAutomationCoordinatorAddress(params.from)) {
    return
  }
  if (
    placement === 'new-child' ||
    (placement === 'current' && !params.terminal && !params.retryOf)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      `${params.from} has no workspace of its own, so --worktree ${placement} has nothing to use. Pass --worktree new-top-level with --repo, or name a workspace with --worktree <selector>. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** Orca cannot wake a headless coordinator, so its receipt says how to wait instead. */
export function workerStartNext(
  params: { from: string },
  ctx: { orchestrationCaller?: OrchestrationEntryCaller },
  receipt: unknown
): unknown {
  const ready = withWorkerStartNext(receipt)
  if (ctx.orchestrationCaller || !isAutomationCoordinatorAddress(params.from)) {
    return ready
  }
  return ready && typeof ready === 'object' && 'next' in ready
    ? { ...ready, next: automationAwaitReports(params.from) }
    : ready
}
