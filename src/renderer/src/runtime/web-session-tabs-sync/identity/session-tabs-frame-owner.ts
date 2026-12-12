import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const SKIP_LOG_INTERVAL_MS = 60_000
const lastSkipLogAt = new Map<string, number>()

/** Whether this client positively knows another runtime owns the frame's worktree.
 *  A paired machine republishes the WSL host workspaces its own window mirrors, without their
 *  terminals; applied per worktree, that partial copy would erase the owner's rows. Read fresh
 *  per frame, so a workspace that moves hosts takes its new owner's first frame. */
export function isSessionTabsFrameFromNonOwner(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now()
): boolean {
  const owner = parseRoutableExecutionHostId(getKnownExecutionHostIdForWorktree(state, worktreeId))
  if (owner?.kind !== 'runtime' || owner.environmentId === environmentId) {
    return false
  }
  const key = `${environmentId}\u0000${worktreeId}`
  const last = lastSkipLogAt.get(key)
  if (last === undefined || now - last >= SKIP_LOG_INTERVAL_MS) {
    lastSkipLogAt.set(key, now)
    console.info(
      `[web-session-tabs-sync] skipped host ${environmentId}'s frame for ${worktreeId}: owned by ${owner.environmentId}`
    )
  }
  return true
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
