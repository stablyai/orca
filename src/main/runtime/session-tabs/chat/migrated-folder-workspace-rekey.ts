import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Finds retired local `folder:<id>` keys recorded in `worktreeMeta.priorWorktreeIds`. */
export function collectMigratedFolderWorktreePairs(
  store: Pick<
    RuntimeStore,
    'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost' | 'getFolderWorkspaces'
  >
): [string, string][] {
  const activeFolderKeys = new Set<string>(
    (store.getFolderWorkspaces?.() ?? []).map((workspace) => folderWorkspaceKey(workspace.id))
  )
  const metaById =
    store.getAllWorktreeMetaForHost?.(LOCAL_EXECUTION_HOST_ID) ?? store.getAllWorktreeMeta()
  const pairs: [string, string][] = []
  for (const [worktreeId, meta] of Object.entries(metaById)) {
    if (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    for (const priorId of meta.priorWorktreeIds ?? []) {
      if (priorId.startsWith('folder:') && !activeFolderKeys.has(priorId)) {
        pairs.push([priorId, worktreeId])
      }
    }
  }
  return pairs
}
