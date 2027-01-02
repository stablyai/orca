import { isDividerKey, type FolderLayout, type FolderPlacement } from './bot-sidebar-folders'

export function folderOf(layout: FolderLayout, key: string): string | null {
  return layout.folders.find((folder) => folder.keys.includes(key))?.id ?? null
}

// A positional drop moves every key; joining or leaving a folder skips those already there.
export function movingKeys(
  layout: FolderLayout,
  keys: readonly string[],
  place: FolderPlacement
): Set<string> {
  const dest = layout.folders.find((f) => f.id === place.folder)
  const filed = new Set((dest ? [dest] : layout.folders).flatMap((f) => f.keys))
  return new Set(
    keys.filter(
      (key) =>
        (!dest || !isDividerKey(key)) &&
        (place.relativeTo !== undefined || (dest ? !filed.has(key) : filed.has(key)))
    )
  )
}

/** What dropping `keys` at `target` does. The drag draws this plan and the drop saves it. */
export function planFolderDrop(
  layout: FolderLayout,
  target: { folder?: string | null; relativeTo?: string; after?: boolean },
  keys: readonly string[],
  manual: boolean
): { place: FolderPlacement; moving: ReadonlySet<string>; switchesToManual: boolean } {
  const { relativeTo, after } = target
  const folder = target.folder ?? (relativeTo ? folderOf(layout, relativeTo) : null)
  // Moving agents into or out of a folder keeps the active sort; only same-container positional drops switch to Manual.
  const keepsPosition =
    relativeTo !== undefined &&
    after !== undefined &&
    (manual || keys.every((key) => folderOf(layout, key) === folder))
  const place = keepsPosition ? { folder, relativeTo, after } : { folder }
  return {
    place,
    moving: movingKeys(layout, keys, place),
    switchesToManual: keepsPosition && !manual
  }
}
