import { isAbsolute, resolve } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'

/** Git never lists a Task Folder root, so its workspace metadata is what registers it. */
export function getLocalTaskFolders(store: Partial<Pick<RuntimeStore, 'getAllWorktreeMeta'>>) {
  const folders: { root: string; members: WorktreeMeta['taskFolderMembers'] }[] = []
  for (const meta of Object.values(store.getAllWorktreeMeta?.() ?? {})) {
    if (
      (!meta.hostId || meta.hostId === LOCAL_EXECUTION_HOST_ID) &&
      meta.taskFolderRoot &&
      isAbsolute(meta.taskFolderRoot)
    ) {
      folders.push({ root: resolve(meta.taskFolderRoot), members: meta.taskFolderMembers })
    }
  }
  return folders
}

export function getLocalTaskFolderRoots(
  store: Partial<Pick<RuntimeStore, 'getAllWorktreeMeta'>>
): string[] {
  return getLocalTaskFolders(store).map(({ root }) => root)
}
