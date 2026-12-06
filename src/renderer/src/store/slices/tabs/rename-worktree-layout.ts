import type { AppState } from '../../types'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { WorktreeLayoutPatch } from './worktree-layout-lifecycle'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'

function rekeyWorktreeEntry<T>(
  map: Record<string, T> | undefined,
  oldWorktreeId: string,
  newWorktreeId: string,
  mapValue: (value: T) => T = (value) => value
): Record<string, T> | undefined {
  if (!map || !(oldWorktreeId in map)) {
    return undefined
  }
  const next = { ...map }
  next[newWorktreeId] = mapValue(map[oldWorktreeId])
  delete next[oldWorktreeId]
  return next
}

// Seam records rebuild through the same set-new-then-delete-old operations, so a held new key is overwritten in place.
function rekeyOperations<T>(
  map: Record<string, T> | undefined,
  oldWorktreeId: string,
  newWorktreeId: string,
  mapValue: (value: T) => T
): [string, T | null][] | undefined {
  return map && oldWorktreeId in map
    ? [
        [newWorktreeId, mapValue(map[oldWorktreeId])],
        [oldWorktreeId, null]
      ]
    : undefined
}

export type WorktreeLayoutRenameValues = {
  terminalBuckets?: WorktreeLayoutPatch['tabsByWorktree']
  browserBuckets?: WorktreeLayoutPatch['browserTabsByWorktree']
  activeBrowser?: WorktreeLayoutPatch['activeBrowserTabIdByWorktree']
  activeFile?: WorktreeLayoutPatch['activeFileIdByWorktree']
  activeTabKinds?: WorktreeLayoutPatch['activeTabTypeByWorktree']
  activeTerminalTab?: WorktreeLayoutPatch['activeTabIdByWorktree']
  tabOrder?: WorktreeLayoutPatch['tabBarOrderByWorktree']
  unifiedBuckets?: WorktreeLayoutPatch['unifiedTabsByWorktree']
  groups?: WorktreeLayoutPatch['groupsByWorktree']
  layout?: WorktreeLayoutPatch['layoutByWorktree']
  activeGroup?: WorktreeLayoutPatch['activeGroupIdByWorktree']
  files?: WorktreeLayoutPatch['openFiles']
}

/** Moves a renamed worktree's tabs, groups, pane layouts and selection to its new id. */
export function renameWorktreeLayoutKeys(
  s: AppState,
  oldWorktreeId: string,
  newWorktreeId: string,
  renameBrowserWorkspace: (workspace: BrowserWorkspace) => BrowserWorkspace,
  partition?: WorktreeLayoutRenameValues,
  movedPath?: (path: string) => string
): Partial<WorktreeLayoutPatch> {
  const withNewWorktreeId = <T extends { worktreeId: string }>(value: T): T =>
    value.worktreeId === oldWorktreeId ? { ...value, worktreeId: newWorktreeId } : value
  const rekey = <T>(map: Record<string, T> | undefined, mapValue?: (value: T) => T) =>
    rekeyWorktreeEntry(map, oldWorktreeId, newWorktreeId, mapValue)
  const rekeyRecord = <T>(map: Record<string, T>, mapValue: (value: T) => T = (value) => value) => {
    const operations = rekeyOperations(map, oldWorktreeId, newWorktreeId, mapValue)
    return operations && replaceRecordEntries(map, operations)
  }
  const rekeyTabBuckets = <T extends { id: string; worktreeId: string }>(
    map: Record<string, T[]>,
    mapTab: (tab: T) => T = (tab) => tab
  ) => {
    const operations = rekeyOperations(map, oldWorktreeId, newWorktreeId, (tabs) =>
      tabs.map((tab) => mapTab(withNewWorktreeId(tab)))
    )
    return operations && replaceTabBuckets(map, operations)
  }
  const patch: Partial<WorktreeLayoutPatch> = {}
  const assign = <K extends keyof WorktreeLayoutPatch>(
    key: K,
    value: WorktreeLayoutPatch[K] | undefined
  ): void => {
    if (value !== undefined) {
      patch[key] = value
    }
  }
  assign(
    'tabsByWorktree',
    partition
      ? partition.terminalBuckets
      : rekeyTabBuckets(s.tabsByWorktree, (tab) =>
          tab.startupCwd && movedPath ? { ...tab, startupCwd: movedPath(tab.startupCwd) } : tab
        )
  )
  assign(
    'browserTabsByWorktree',
    partition
      ? partition.browserBuckets
      : rekey(s.browserTabsByWorktree, (workspaces) => workspaces.map(renameBrowserWorkspace))
  )
  assign(
    'activeBrowserTabIdByWorktree',
    partition ? partition.activeBrowser : rekey(s.activeBrowserTabIdByWorktree)
  )
  assign(
    'activeFileIdByWorktree',
    partition ? partition.activeFile : rekey(s.activeFileIdByWorktree)
  )
  assign(
    'activeTabTypeByWorktree',
    partition ? partition.activeTabKinds : rekey(s.activeTabTypeByWorktree)
  )
  assign(
    'activeTabIdByWorktree',
    partition ? partition.activeTerminalTab : rekey(s.activeTabIdByWorktree)
  )
  assign('tabBarOrderByWorktree', partition ? partition.tabOrder : rekey(s.tabBarOrderByWorktree))
  assign(
    'unifiedTabsByWorktree',
    partition ? partition.unifiedBuckets : rekeyTabBuckets(s.unifiedTabsByWorktree)
  )
  assign(
    'groupsByWorktree',
    partition
      ? partition.groups
      : rekeyRecord(s.groupsByWorktree, (groups) => groups.map(withNewWorktreeId))
  )
  assign('layoutByWorktree', partition ? partition.layout : rekeyRecord(s.layoutByWorktree))
  assign(
    'activeGroupIdByWorktree',
    partition ? partition.activeGroup : rekeyRecord(s.activeGroupIdByWorktree)
  )
  assign(
    'openFiles',
    partition
      ? partition.files
      : s.openFiles?.some((f) => f.worktreeId === oldWorktreeId)
        ? s.openFiles.map(withNewWorktreeId)
        : undefined
  )
  return patch
}
