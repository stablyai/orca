// Folder fold writes shared by the list's view filter: the S0 restore, the filter unfolds and
// collapse-all. Main window folds live in the shared layout (`saveFolders`); a secondary window
// folds only its own `collapsedGroups` keys (`bot-folder:<id>`), the split `toggleBotFolder` uses.
import { useAppStore } from '@/store'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import { botFolderFoldKey } from '../../../../shared/bots/folders/bot-folder-mirror'
import { readBotFolders, saveFolders } from './folders/bot-folder-storage'
import {
  sessionFoldKeys,
  targetFolds,
  type FoldWrite,
  type FolderListRow
} from './folder-filter-state'

/** The main window's saved layout already sits at `target` for every folder `target` names. */
function foldsMatch(target: ReadonlyMap<string, boolean>): boolean {
  return !readBotFolders().some(
    (folder) => target.has(folder.id) && target.get(folder.id) !== folder.folded
  )
}

/** Puts this window's own `collapsedGroups` folder folds at `target`. */
function restoreOwnFolds(target: ReadonlyMap<string, boolean>): void {
  const { collapsedGroups: before, setCollapsedGroups } = useAppStore.getState()
  const keys: string[] = []
  const next = new Set(before)
  for (const [id, folded] of target) {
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

/** Applies a restore in one write: `base` everywhere, then the still-active sources' folders open
 *  (S-FOLD-2 / S-FOLD-6). Main writes the shared layout and calls `onSettled` only once the save
 *  landed (a failed save keeps `pending` on the state for a retry); a secondary window writes its
 *  own folds and settles at once. `isStale` guards a request the state has moved past. */
export function restoreFoldSnapshot(
  write: FoldWrite,
  isStale: () => boolean,
  onSettled: () => void
): void {
  const target = targetFolds(write)
  if (isSecondaryAppWindow()) {
    if (isStale()) {
      return
    }
    restoreOwnFolds(target)
    onSettled()
    return
  }
  void saveFolders((layout) => {
    if (isStale()) {
      return layout
    }
    const changed = layout.folders.some(
      (folder) => target.has(folder.id) && target.get(folder.id) !== folder.folded
    )
    if (!changed) {
      return layout
    }
    return {
      ...layout,
      folders: layout.folders.map((folder) =>
        target.has(folder.id) ? { ...folder, folded: target.get(folder.id) === true } : folder
      )
    }
  }).then((saved) => {
    if (saved || foldsMatch(target)) {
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

/** Expand all visible folders (R22: folder level only, R23: no snapshot rewrite, no chat folds).
 *  Main opens the folders its rows show in the shared layout; a secondary window clears them from
 *  its own `collapsedGroups`. */
export function expandAllFoldWrites(rows: readonly FolderListRow[]): void {
  const ids = rows.flatMap((row) => (row.kind === 'folder' ? [row.folder.id] : []))
  if (!ids.length) {
    return
  }
  if (isSecondaryAppWindow()) {
    const { collapsedGroups: before, setCollapsedGroups } = useAppStore.getState()
    const keys = ids.map(botFolderFoldKey).filter((key) => before.has(key))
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
  const open = new Set(ids)
  void saveFolders((layout) =>
    layout.folders.every((folder) => !open.has(folder.id) || !folder.folded)
      ? layout
      : {
          ...layout,
          folders: layout.folders.map((folder) =>
            open.has(folder.id) && folder.folded ? { ...folder, folded: false } : folder
          )
        }
  )
}
