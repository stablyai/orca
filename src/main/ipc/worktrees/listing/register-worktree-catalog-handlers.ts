import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { EMPTY_RETIRED_NAME_REGISTRY } from '../../../../shared/worktree/naming/retired-name-registry'
import { getRetiredNameRegistryForRepo } from '../../../workspaces/removal/retirement/worktree-name-retirement'
import type { WorktreeIpcContext } from '../worktree-ipc-context'

export function registerWorktreeCatalogHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { store } = context

  ipc.handle('worktrees:listRetiredNames', async (_event, args: { repoId: string }) => {
    const repo = store.getRepo(args.repoId)
    if (!repo) {
      return EMPTY_RETIRED_NAME_REGISTRY
    }
    return getRetiredNameRegistryForRepo(store, repo, store.getRepos(), store.getSettings(), {
      passive: true
    })
  })
}
