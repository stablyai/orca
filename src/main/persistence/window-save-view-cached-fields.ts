import { setSafeProp } from '../../shared/workspace-layout/persistence/stored-record-fields'
import type {
  WindowViewRecord,
  WindowViewRecordMapName
} from '../../shared/workspace-layout/persistence/window-view-record'
import type { ViewSaveField } from '../../shared/workspace-layout/persistence/workspace-layout-save-view-fields'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-model'

export const ownViewEntry = <T>(
  record: Record<string, T> | undefined,
  key: string
): T | undefined => (record && Object.hasOwn(record, key) ? record[key] : undefined)

export function setOrDeleteViewEntry<T>(
  target: Record<string, T>,
  key: string,
  value: T | undefined
): void {
  if (value === undefined) {
    delete target[key]
  } else {
    setSafeProp(target, key, value)
  }
}

export function pickKeptViewMap<T>(
  source: Record<string, T>,
  keys: readonly string[]
): Record<string, T> {
  const out: Record<string, T> = {}
  for (const key of keys) {
    if (Object.hasOwn(source, key)) {
      setSafeProp(out, key, source[key]!)
    }
  }
  return out
}

const VIEW_MAP_FIELDS: Record<WindowViewRecordMapName, readonly ViewSaveField[]> = {
  groups: ['tabGroups'],
  lastFocusedAt: ['unifiedTabs'],
  tabLabels: ['unifiedTabs'],
  editorDrafts: ['openFilesByWorktree'],
  browserTabs: ['browserTabsByWorktree'],
  terminalRows: ['tabsByWorktree', 'unifiedTabs'],
  panes: ['terminalLayoutsByTabId', 'tabsByWorktree'],
  scrollback: ['terminalLayoutsByTabId']
}

export function markChangedFieldsForMap(
  changedKeys: Set<string>,
  changedKeysByField: Map<ViewSaveField, Set<string>>,
  map: WindowViewRecordMapName,
  key: string
): void {
  changedKeys.add(key)
  for (const field of VIEW_MAP_FIELDS[map]) {
    let set = changedKeysByField.get(field)
    if (!set) {
      set = new Set<string>()
      changedKeysByField.set(field, set)
    }
    set.add(key)
  }
}

export function collectAffectedWorkspaces(
  workspaces: Readonly<Record<string, WorkspaceLayout>>,
  record: WindowViewRecord,
  addedVisitedOwners: readonly string[]
): { affectedKeys: string[]; recordKeySet: Set<string> } {
  const affected = new Set<string>()
  const recordKeySet = new Set<string>()
  for (const key of record.workspaces) {
    recordKeySet.add(key)
    if (Object.hasOwn(workspaces, key)) {
      affected.add(key)
    }
  }
  for (const key of addedVisitedOwners) {
    if (Object.hasOwn(workspaces, key)) {
      affected.add(key)
    }
  }
  if (record.panes || record.terminalRows || record.scrollback) {
    for (const [key, workspace] of Object.entries(workspaces)) {
      if (affected.has(key)) {
        continue
      }
      let hits = false
      for (const tab of workspace.tabs) {
        if (tab.kind !== 'terminal') {
          continue
        }
        if (
          (record.panes && Object.hasOwn(record.panes, tab.entityId)) ||
          (record.terminalRows && Object.hasOwn(record.terminalRows, tab.entityId))
        ) {
          hits = true
          break
        }
        if (record.scrollback) {
          for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
            if (Object.hasOwn(record.scrollback, leafId)) {
              hits = true
              break
            }
          }
          if (hits) {
            break
          }
        }
      }
      if (hits) {
        affected.add(key)
      }
    }
  }
  return { affectedKeys: [...affected], recordKeySet }
}
