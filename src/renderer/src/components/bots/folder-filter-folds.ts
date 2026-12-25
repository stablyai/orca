// Folder fold writes shared by the list's view filter: the S0 restore, the filter unfolds and
// collapse-all. Main window folds live in the shared layout (`saveFolders`); a secondary window
// folds only its own `collapsedGroups` keys (`botFolder:<id>`), the split `toggleBotFolder` uses.
import { useAppStore } from '@/store'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import { botFolderFoldKey } from '../../../../shared/bots/bot-folder-mirror'
import { readBotFolders, saveFolders } from './bot-folder-storage'
import { sessionFoldKeys, type FolderListRow } from './folder-filter-state'

/** The main window's saved layout already sits at `snap` for every folder `snap` names. */
function foldsMatch(snap: ReadonlyMap<string, boolean>): boolean {
  return !readBotFolders().some(
    (folder) => snap.has(folder.id) && snap.get(folder.id) !== folder.folded
  )
}

/** Puts this window's own `collapsedGroups` folder folds at `snap`. */
function restoreOwnFolds(snap: ReadonlyMap<string, boolean>): void {
  const { collapsedGroups: before, setCollapsedGroups } = useAppStore.getState()
  const keys: string[] = []
  const next = new Set(before)
  for (const [id, folded] of snap) {
    const key = botFolderFoldKey(id)
    keys.push(key)
    if (folded) {
      next.add(key)
    } else {
      next.delete(key)
    }
  }
  if (keys.some((key) => before.has(key) !== next.has(key))) {
    setCollapsedGroups(recordCollapsedGroupChanges(before, next, keys))
  }
}

/** Back to N: every folder returns to S0. Main writes the shared layout and calls `onSettled` only
 *  once the save landed (a failed save keeps S0 on the state for a retry); a secondary window
 *  writes its own folds and settles at once. `isFilteringNow` guards a stale request. */
export function restoreFoldSnapshot(
  snap: ReadonlyMap<string, boolean>,
  isFilteringNow: () => boolean,
  onSettled: () => void
): void {
  if (isSecondaryAppWindow()) {
    if (isFilteringNow()) {
      return
    }
    restoreOwnFolds(snap)
    onSettled()
    return
  }
  void saveFolders((layout) => {
    if (isFilteringNow()) {
      return layout
    }
    const changed = layout.folders.some(
      (folder) => snap.has(folder.id) && snap.get(folder.id) !== folder.folded
    )
    if (!changed) {
      return layout
    }
    return {
      ...layout,
      folders: layout.folders.map((folder) =>
        snap.has(folder.id) ? { ...folder, folded: snap.get(folder.id) === true } : folder
      )
    }
  }).then((saved) => {
    if (saved || foldsMatch(snap)) {
      onSettled()
    }
  })
}

/** Opens the folders in `ids` for the active filter. `active` re-checks inside the write that the
 *  filter still stands, so a stale request cannot unfold a folder after its filter was cleared. */
export function unfoldFoldIds(ids: ReadonlySet<string>, active: () => boolean): void {
  if (!ids.size) {
    return
  }
  if (isSecondaryAppWindow()) {
    if (!active()) {
      return
    }
    const { collapsedGroups: before, setCollapsedGroups } = useAppStore.getState()
    const keys = Array.from(ids, botFolderFoldKey).filter((key) => before.has(key))
    if (!keys.length) {
      return
    }
    const next = new Set(before)
    for (const key of keys) {
      next.delete(key)
    }
    setCollapsedGroups(recordCollapsedGroupChanges(before, next, keys))
    return
  }
  void saveFolders((layout) => {
    if (!active() || !layout.folders.some((folder) => ids.has(folder.id) && folder.folded)) {
      return layout
    }
    return {
      ...layout,
      folders: layout.folders.map((folder) =>
        ids.has(folder.id) && folder.folded ? { ...folder, folded: false } : folder
      )
    }
  })
}

/** Collapse all: every bot's chats fold; the main window folds every saved folder in the shared
 *  layout, a secondary window folds only the folder rows it shows, in its own `collapsedGroups`. */
export function collapseAllFoldWrites(rows: readonly FolderListRow[]): void {
  const secondary = isSecondaryAppWindow()
  const keys = sessionFoldKeys(rows)
  if (secondary) {
    for (const row of rows) {
      if (row.kind === 'folder') {
        keys.push(botFolderFoldKey(row.folder.id))
      }
    }
  }
  const { collapsedGroups: before, setCollapsedGroups } = useAppStore.getState()
  const next = new Set(before)
  for (const key of keys) {
    next.add(key)
  }
  if (next.size !== before.size) {
    setCollapsedGroups(recordCollapsedGroupChanges(before, next, keys))
  }
  if (secondary) {
    return
  }
  void saveFolders((layout) =>
    layout.folders.every((folder) => folder.folded)
      ? layout
      : {
          ...layout,
          folders: layout.folders.map((folder) =>
            folder.folded ? folder : { ...folder, folded: true }
          )
        }
  )
}
