import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

/** Recursive home removal must not erase a separately registered checkout. */
export function refuseBotHomeWorktrees(
  store: Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'> | null,
  home: string
): void {
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  const worktrees = readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)
  for (const id of Object.keys(worktrees)) {
    const path = splitWorktreeIdForFilesystem(id)?.worktreePath
    if (path && isPathInsideOrEqual(home, path)) {
      throw new Error(
        `Cannot delete the bot home: it contains a registered worktree at ${path}. Move the worktree outside the home or keep the bot home folder.`
      )
    }
  }
}
