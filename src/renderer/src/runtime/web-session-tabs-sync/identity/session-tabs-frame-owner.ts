import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { isFrameDrawnServerWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const SKIP_LOG_INTERVAL_MS = 60_000
const lastSkipLogAt = new Map<string, number>()

/** The known owner whose rows this frame must not touch: a relayed WSL host, which the catalog does
 *  not list, or a server whose layout frames draw the worktree. Null for any other owner: rows are
 *  reconciled per runtime, and a paired desktop alone knows its own pages there (#77165). Read fresh
 *  per frame, so a workspace that moves hosts takes its new owner's first frame. */
export function sessionTabsFrameOtherOwner(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now()
): string | null {
  const owner = parseRoutableExecutionHostId(getKnownExecutionHostIdForWorktree(state, worktreeId))
  if (owner?.kind !== 'runtime' || owner.environmentId === environmentId) {
    return null
  }
  if (
    !parseRelayedWslHostEnvironmentId(owner.environmentId) &&
    !isFrameDrawnServerWorkspace(owner.environmentId, worktreeId)
  ) {
    return null
  }
  const key = `${environmentId}\u0000${worktreeId}`
  const last = lastSkipLogAt.get(key)
  if (last === undefined || now - last >= SKIP_LOG_INTERVAL_MS) {
    lastSkipLogAt.set(key, now)
    console.info(
      `[web-session-tabs-sync] skipped host ${environmentId}'s frame for ${worktreeId}: owned by ${owner.environmentId}`
    )
  }
  return owner.environmentId
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
