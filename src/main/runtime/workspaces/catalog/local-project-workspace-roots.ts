import {
  LOCAL_EXECUTION_HOST_ID,
  isRepoOnCatalogHost
} from '../../../../shared/execution-host/execution-host'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { getProjectedWorktreeLineage } from '../../../../shared/worktree/lineage/workspace-lineage-graph'
import type { DetectedWorktree } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export function isActiveFolderParent(
  store: RuntimeStore | null,
  folderId: string,
  instanceId?: string | null
) {
  const folder = store?.getFolderWorkspace?.(folderId)
  return !!folder && !folder.isArchived && (!instanceId || instanceId === folder.id)
}

function localParentMeta(store: RuntimeStore | null, id: string) {
  const repoId = getRepoIdFromWorktreeId(id)
  const repo = store?.getRepoForHost?.(repoId, LOCAL_EXECUTION_HOST_ID)
  return repo && isRepoOnCatalogHost(repo)
    ? store?.getWorktreeMetaForHost?.(id, LOCAL_EXECUTION_HOST_ID)
    : undefined
}

export function localProjectWorkspaceRoots(
  store: RuntimeStore | null,
  repoId: string,
  rows: readonly DetectedWorktree[]
) {
  const localRows = rows.filter((row) => row.hostId === LOCAL_EXECUTION_HOST_ID)
  const byId = new Map(localRows.map((row) => [row.id, row]))
  return localRows.filter((row) => {
    // The listing already resolved legacy edges against both incarnations and their host.
    if (!row.visible || getProjectedWorktreeLineage(row, {})) {
      return false
    }
    const key = worktreeWorkspaceKey(row.id)
    const cross = store?.getCrossStoreWorkspaceLineage?.(key)
    if (cross && cross.childInstanceId === row.instanceId) {
      return false
    }
    const edge = store?.getWorkspaceLineage?.(key)
    if (
      !edge ||
      edge.childWorkspaceKey !== key ||
      (edge.childInstanceId && edge.childInstanceId !== row.instanceId)
    ) {
      return true
    }
    const parent = parseWorkspaceKey(edge.parentWorkspaceKey)
    if (parent?.type === 'folder') {
      return !isActiveFolderParent(store, parent.folderWorkspaceId, edge.parentInstanceId)
    }
    if (parent?.type !== 'worktree' || parent.worktreeId === row.id) {
      return true
    }
    const legacy = store?.getWorktreeLineage?.(row.id)
    if (
      legacy &&
      legacy.parentWorktreeId === parent.worktreeId &&
      legacy.worktreeInstanceId === edge.childInstanceId &&
      legacy.parentWorktreeInstanceId === edge.parentInstanceId
    ) {
      // Its mirror cannot revive an edge rejected by the listing (including a cycle).
      return true
    }
    const current =
      getRepoIdFromWorktreeId(parent.worktreeId) === repoId
        ? byId.get(parent.worktreeId)
        : localParentMeta(store, parent.worktreeId)
    return !current || (!!edge.parentInstanceId && edge.parentInstanceId !== current.instanceId)
  })
}
