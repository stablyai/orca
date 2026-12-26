import type { WorktreeWatcherRemoval } from '../../../workspaces/removal/worktree-watcher-removal'
import type * as FilesystemWatcherLocalRemoval from './filesystem-watcher-local-removal'

let localRemovalModule: typeof FilesystemWatcherLocalRemoval | null = null
let localRemovalPromise: Promise<typeof FilesystemWatcherLocalRemoval> | null = null

function loadLocalRemoval(): Promise<typeof FilesystemWatcherLocalRemoval> {
  if (localRemovalModule) {
    return Promise.resolve(localRemovalModule)
  }
  return (localRemovalPromise ??= import('./filesystem-watcher-local-removal')
    .then((mod) => {
      localRemovalModule = mod
      return mod
    })
    .catch((error: unknown) => {
      localRemovalPromise = null
      throw error
    }))
}

/** The desktop binding for {@link WorktreeWatcherRemoval}. Installed during startup. */
export const desktopWorktreeWatcherRemoval: WorktreeWatcherRemoval = {
  closeLocal: async (worktreePath, deadline) => {
    const mod = await loadLocalRemoval()
    return deadline
      ? mod.closeLocalWatcherForWorktreePath(worktreePath, deadline)
      : mod.closeLocalWatcherForWorktreePath(worktreePath)
  },
  restoreLocal: async (worktreePath) => {
    const mod = await loadLocalRemoval()
    return mod.restoreLocalWatcherAfterFailedRemoval(worktreePath)
  },
  forgetLocal: (worktreePath) => {
    if (localRemovalModule) {
      localRemovalModule.forgetLocalWatcherRemovalSnapshot(worktreePath)
      return
    }
    if (localRemovalPromise) {
      void localRemovalPromise
        .then((mod) => mod.forgetLocalWatcherRemovalSnapshot(worktreePath))
        .catch(() => undefined)
    }
  }
}
