import type { WorkspaceSleepOutcome } from '../../../../../shared/workspace/lifecycle/workspace-sleep'

/** Map a worktree.sleep RPC reply onto the window's sleep outcome shape. */
export function webWorktreeSleepOutcome(
  worktreeId: string,
  reply: Partial<WorkspaceSleepOutcome> | null | undefined
): WorkspaceSleepOutcome {
  return {
    worktreeId,
    ...(typeof reply?.failure === 'string' ? { failure: reply.failure } : {}),
    chatFailed: reply?.chatFailed === true,
    receipts: Array.isArray(reply?.receipts) ? reply.receipts : [],
    ...(reply?.vmSuspendFailure !== undefined ? { vmSuspendFailure: reply.vmSuspendFailure } : {}),
    ...(reply?.unverifiable === true ? { unverifiable: true } : {}),
    ...(typeof reply?.expectedVmId === 'string' || reply?.expectedVmId === null
      ? { expectedVmId: reply.expectedVmId }
      : {})
  }
}
