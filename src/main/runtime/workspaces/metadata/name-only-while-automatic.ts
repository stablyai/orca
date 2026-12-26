import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { worktreeDisplayName } from '../../../workspaces/catalog/worktree-metadata-merge'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** `updates` without its name once someone named the workspace; call it right before the write. */
export function withoutNameOnceChosen(
  store: Pick<RuntimeStore, 'getWorktreeMeta' | 'getWorktreeMetaForHost'>,
  target: HostWorktreeTarget,
  branch: string,
  updates: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const meta =
    store.getWorktreeMetaForHost?.(target.id, target.hostId) ?? store.getWorktreeMeta(target.id)
  const shown = worktreeDisplayName(meta, branch.replace(/^refs\/heads\//, ''), '')
  if (shown.displayNameMode !== 'fixed') {
    return updates
  }
  const {
    displayName: _name,
    displayNameIsPinned: _pinned,
    pendingFirstAgentMessageRename: _pending,
    firstAgentMessageRenameError: _error,
    ...rest
  } = updates
  return rest
}
