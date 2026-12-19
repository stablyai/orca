import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { isAutomationCoordinatorAddress } from '../../../../../../../shared/orchestration/automation-coordinator'
import { AWAIT_WAKE, automationAwaitReports, withWorkerStartNext } from '../../receipt-next'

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

function runIdOf(receipt: object): string | undefined {
  return 'runId' in receipt && typeof receipt.runId === 'string' ? receipt.runId : undefined
}

/** Orca cannot wake a headless coordinator, so a start receipt says how to wait instead.
 * Ready receipts lead with AWAIT_WAKE, kept warnings follow; starting receipts get the wait appended. */
export function withAutomationWait(
  params: { from: string },
  ctx: { orchestrationCaller?: OrchestrationEntryCaller },
  received: unknown,
  /** Fields to add to an object receipt, such as the remote start's mode. */
  extra: Record<string, unknown> = {}
): unknown {
  const receipt = received && typeof received === 'object' ? { ...received, ...extra } : received
  if (ctx.orchestrationCaller || !isAutomationCoordinatorAddress(params.from)) {
    return receipt
  }
  if (!receipt || typeof receipt !== 'object' || !('next' in receipt)) {
    return receipt
  }
  const { next } = receipt
  if (typeof next !== 'string') {
    return receipt
  }
  const wait = automationAwaitReports(params.from, runIdOf(receipt))
  if (next.startsWith(AWAIT_WAKE)) {
    return { ...receipt, next: wait + next.slice(AWAIT_WAKE.length) }
  }
  // A start still waiting on its agent promises a wake Orca cannot give, from any start path.
  return 'state' in receipt && receipt.state === 'starting'
    ? { ...receipt, next: `${next} ${wait}` }
    : receipt
}

/** The local start's receipt, with the automation wait instruction when the caller is headless. */
export function workerStartNext(
  params: { from: string },
  ctx: { orchestrationCaller?: OrchestrationEntryCaller },
  receipt: unknown
): unknown {
  return withAutomationWait(params, ctx, withWorkerStartNext(receipt))
}

/** The automation address when a headless coordinator, not an Orca pane, is starting the worker. */
export function headlessAutomationCaller(
  from: string,
  caller: OrchestrationEntryCaller | undefined
): string | undefined {
  return !caller && isAutomationCoordinatorAddress(from) ? from : undefined
}
