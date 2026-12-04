import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'

const indexes = new WeakMap<
  readonly FolderWorkspace[],
  { length: number; byId: Map<string, FolderWorkspace>; duplicates: Set<string> }
>()

/** One folder workspace by id without scanning them all. Create, removal and hydration replace
 *  the array, so an index of its records stays exact; a rename edits the record it returns; an
 *  in-place append (catalog migration) changes the length and rebuilds. */
export function findFolderWorkspace(
  list: readonly FolderWorkspace[],
  id: string,
  requireUniqueId = false
): FolderWorkspace | undefined {
  let index = indexes.get(list)
  if (index?.length !== list.length) {
    const byId = new Map<string, FolderWorkspace>()
    const duplicates = new Set<string>()
    for (const workspace of list) {
      if (byId.has(workspace.id)) {
        duplicates.add(workspace.id)
      }
      byId.set(workspace.id, workspace)
    }
    index = { length: list.length, byId, duplicates }
    indexes.set(list, index)
  }
  return requireUniqueId && index.duplicates.has(id) ? undefined : index.byId.get(id)
}
