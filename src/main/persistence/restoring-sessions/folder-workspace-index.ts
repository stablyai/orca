import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'

const indexes = new WeakMap<
  readonly FolderWorkspace[],
  {
    length: number
    byId: Map<string, FolderWorkspace>
    allById: Map<string, FolderWorkspace[]>
  }
>()

const EMPTY_FOLDERS: readonly FolderWorkspace[] = []

function indexOf(list: readonly FolderWorkspace[]) {
  let index = indexes.get(list)
  if (index?.length !== list.length) {
    const byId = new Map<string, FolderWorkspace>()
    const allById = new Map<string, FolderWorkspace[]>()
    for (const workspace of list) {
      byId.set(workspace.id, workspace)
      const existing = allById.get(workspace.id)
      if (existing) {
        existing.push(workspace)
      } else {
        allById.set(workspace.id, [workspace])
      }
    }
    index = { length: list.length, byId, allById }
    indexes.set(list, index)
  }
  return index
}

/** One folder workspace by id without scanning them all. Create, removal and hydration replace
 *  the array, so an index of its records stays exact; a rename edits the record it returns; an
 *  in-place append (catalog migration) changes the length and rebuilds. */
export function findFolderWorkspace(
  list: readonly FolderWorkspace[],
  id: string
): FolderWorkspace | undefined {
  return indexOf(list).byId.get(id)
}

/** All folder workspaces matching `id` without copying or sorting the catalog (preserves duplicate-id ambiguity checks). */
export function findFolderWorkspacesById(
  list: readonly FolderWorkspace[],
  id: string
): readonly FolderWorkspace[] {
  return indexOf(list).allById.get(id) ?? EMPTY_FOLDERS
}
