import type { CrossStoreLineageInputs } from './cross-store-lineage-records'
import type { RuntimeStatuses } from '../../runtime-status/views/runtime-status-owner'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import { selectSidebarLineageParentIdentities } from './cross-store-lineage-parents'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'

const NO_FOLDERS: readonly FolderWorkspace[] = []
const EMPTY_FOLDER_ANCESTORS: ReadonlyMap<string, readonly FolderWorkspace[]> = new Map()

let lastFolderAncestors: {
  parents: ReturnType<typeof selectSidebarLineageParentIdentities>
  folders: readonly FolderWorkspace[] | undefined
  result: ReadonlyMap<string, readonly FolderWorkspace[]>
} | null = null

/** Folder workspaces the sidebar nests each workspace identity beneath, nearest first, memoized. */
export function selectFolderAncestorsByIdentity(
  state: CrossStoreLineageInputs,
  statuses: RuntimeStatuses
): ReadonlyMap<string, readonly FolderWorkspace[]> {
  const parents = selectSidebarLineageParentIdentities(state, statuses)
  const folders = selectFolderWorkspaces(state)
  const previous = lastFolderAncestors
  if (previous && previous.parents === parents && previous.folders === folders) {
    return previous.result
  }
  if (!parents || parents.size === 0 || !folders || folders.length === 0) {
    lastFolderAncestors = { parents, folders, result: EMPTY_FOLDER_ANCESTORS }
    return EMPTY_FOLDER_ANCESTORS
  }
  const folderByIdentity = new Map<string, FolderWorkspace>()
  for (const folder of folders) {
    folderByIdentity.set(getFolderWorkspaceHostIdentity(folder), folder)
  }
  const result = new Map<string, readonly FolderWorkspace[]>()
  // The sidebar's parents carry no loops, so each chain ends.
  const ancestorsOf = (identity: string): readonly FolderWorkspace[] => {
    const known = result.get(identity)
    if (known) {
      return known
    }
    const parent = parents.get(identity)
    const folder = parent === undefined ? undefined : folderByIdentity.get(parent)
    let ancestors: readonly FolderWorkspace[]
    if (parent === undefined) {
      ancestors = NO_FOLDERS
    } else {
      const parentAncestors = ancestorsOf(parent)
      ancestors = folder
        ? parentAncestors.length === 0
          ? [folder]
          : [folder, ...parentAncestors]
        : parentAncestors
    }
    result.set(identity, ancestors)
    return ancestors
  }
  for (const identity of parents.keys()) {
    ancestorsOf(identity)
  }
  lastFolderAncestors = { parents, folders, result }
  return result
}
