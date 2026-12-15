import { isAbsolute, resolve } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'

/** Git never lists a Task Folder root, so its workspace metadata is what registers it. */
export function getLocalTaskFolderRoots(
  store: Partial<Pick<RuntimeStore, 'getAllWorktreeMeta'>>
): string[] {
  const roots: string[] = []
  for (const meta of Object.values(store.getAllWorktreeMeta?.() ?? {})) {
    if (
      (!meta.hostId || meta.hostId === LOCAL_EXECUTION_HOST_ID) &&
      meta.taskFolderRoot &&
      isAbsolute(meta.taskFolderRoot)
    ) {
      roots.push(resolve(meta.taskFolderRoot))
    }
  }
  return roots
}
