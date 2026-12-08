import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'

/** The workspace's own-host stamp is a hand-over, which Move to Project must release. */
export function isHandedOverWorkspace(store: RuntimeStore, worktree: ResolvedWorktree): boolean {
  const hostId = worktree.identity?.executionHostId ?? worktree.hostId
  const meta =
    hostId !== undefined && store.peekWorktreeMetaForHost
      ? store.peekWorktreeMetaForHost(worktree.id, hostId)
      : store.getWorktreeMeta(worktree.id)
  return meta?.botOwner?.how === 'handed-over'
}
