import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const SKIP_LOG_INTERVAL_MS = 60_000
const lastSkipLogAt = new Map<string, number>()

/** The other runtime this client positively knows owns the worktree; null otherwise. Read fresh per
 *  frame, so a workspace that moves hosts takes its new owner's first frame. */
export function otherRuntimeOwningWorktree(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string
): string | null {
  const owner = parseRoutableExecutionHostId(getKnownExecutionHostIdForWorktree(state, worktreeId))
  return owner?.kind === 'runtime' && owner.environmentId !== environmentId
    ? owner.environmentId
    : null
}

/** The relayed WSL host whose own frames already list every page of this worktree; null otherwise.
 *  Its paired machine republishes the workspaces its window mirrors, a partial copy to skip whole.
 *  Any other owner lacks a paired desktop's own pages, so that desktop's frame applies (#77165). */
export function sessionTabsFrameOtherOwner(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now()
): string | null {
  const owner = otherRuntimeOwningWorktree(state, environmentId, worktreeId)
  if (!owner || !parseRelayedWslHostEnvironmentId(owner)) {
    return null
  }
  const key = `${environmentId}\u0000${worktreeId}`
  const last = lastSkipLogAt.get(key)
  if (last === undefined || now - last >= SKIP_LOG_INTERVAL_MS) {
    lastSkipLogAt.set(key, now)
    console.info(
      `[web-session-tabs-sync] skipped host ${environmentId}'s frame for ${worktreeId}: owned by ${owner}`
    )
  }
  return owner
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
