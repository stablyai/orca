import {
  getIndexedLocalTaskFolderRoots,
  collectLocalTaskFolderRoots
} from '../../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'

/** Git never lists a Task Folder root, so its workspace metadata is what registers it. */
export function getLocalTaskFolderRoots(
  store: Partial<Pick<RuntimeStore, 'getAllWorktreeMeta'>>
): readonly string[] {
  const meta = store.getAllWorktreeMeta?.() ?? {}
  return getIndexedLocalTaskFolderRoots(meta)?.roots ?? collectLocalTaskFolderRoots(meta)
}

export function hasLocalTaskFolderRoot(
  store: Partial<Pick<RuntimeStore, 'getAllWorktreeMeta'>>,
  targetPath: string
): boolean {
  const meta = store.getAllWorktreeMeta?.() ?? {}
  return (
    getIndexedLocalTaskFolderRoots(meta)?.rootSet.has(targetPath) ??
    collectLocalTaskFolderRoots(meta).includes(targetPath)
  )
}
