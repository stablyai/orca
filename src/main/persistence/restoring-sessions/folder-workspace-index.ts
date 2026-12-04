import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'

/** Only freshly created folders may need a full first save before a keyed external effect. */
export const folderCreationGenerations = new WeakMap<FolderWorkspace, number>()

export function isDurableFolderWorkspace(
  folders: readonly FolderWorkspace[],
  id: string,
  generation: number
): boolean {
  const folder = findFolderWorkspace(folders, id)
  return Boolean(folder && (folderCreationGenerations.get(folder) ?? -1) <= generation)
}

const indexes = new WeakMap<
  readonly FolderWorkspace[],
  { length: number; byId: Map<string, FolderWorkspace> }
>()

/** One folder workspace by id without scanning them all. Create, removal and hydration replace
 *  the array, so an index of its records stays exact; a rename edits the record it returns; an
 *  in-place append (catalog migration) changes the length and rebuilds. */
export function findFolderWorkspace(
  list: readonly FolderWorkspace[],
  id: string
): FolderWorkspace | undefined {
  let index = indexes.get(list)
  if (index?.length !== list.length) {
    index = {
      length: list.length,
      byId: new Map(list.map((workspace) => [workspace.id, workspace]))
    }
    indexes.set(list, index)
  }
  return index.byId.get(id)
}
