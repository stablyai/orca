import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { isEditorTabContentType } from './editor-tab-content-type'
import { hasPendingEntityTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'

const indexes = new WeakMap<readonly OpenFile[], Map<string, OpenFile>>()
export function openFileIndex(files: readonly OpenFile[]): ReadonlyMap<string, OpenFile> {
  let index = indexes.get(files)
  if (!index) {
    index = new Map<string, OpenFile>()
    for (const file of files) {
      index.set(file.id, file)
    }
    indexes.set(files, index)
  }
  return index
}

const duplicateGroups = new WeakMap<readonly OpenFile[], Map<string, OpenFile[]>>()

// Keep original order when multiple records temporarily share an ID.
export function openFilesGroupedById(
  files: readonly OpenFile[]
): ReadonlyMap<string, readonly OpenFile[]> {
  let groups = duplicateGroups.get(files)
  if (!groups) {
    groups = Map.groupBy(files, (file) => file.id)
    duplicateGroups.set(files, groups)
  }
  return groups
}

export function firstOpenFileById(files: readonly OpenFile[], id: string): OpenFile | undefined {
  const index = openFileIndex(files)
  return index.size === files.length ? index.get(id) : openFilesGroupedById(files).get(id)?.[0]
}

/** Placement belongs to tabs; an unreferenced content record is never another visible tab. */
export function workspaceEditorFiles(
  files: readonly OpenFile[],
  tabs: readonly Tab[] | undefined
): OpenFile[] {
  const index = openFileIndex(files)
  const ids = new Set<string>()
  tabs?.forEach((tab) => {
    if (isEditorTabContentType(tab.contentType)) {
      ids.add(tab.entityId)
    }
  })
  const result: OpenFile[] = []
  for (const id of ids) {
    const file = index.get(id)
    if (file) {
      result.push(file)
    }
  }
  return result
}
export function editorContentIsReferenced(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  entityId: string,
  exceptTabId?: string | ReadonlySet<string>
): boolean {
  const index = editorPlacementIndex(state.unifiedTabsByWorktree)
  const references = index.tabIdsByEntityId.get(entityId)
  const hasOtherReference =
    references !== undefined &&
    (exceptTabId === undefined
      ? references.size > 0
      : typeof exceptTabId === 'string'
        ? references.size > (references.has(exceptTabId) ? 1 : 0)
        : [...references].some((id) => !exceptTabId.has(id)))
  return hasOtherReference || hasPendingEntityTab(null, entityId, exceptTabId)
}

type PlacementIndex = {
  tabById: Map<string, Tab>
  workspaceByTabId: Map<string, string>
  workspacesByEntityId: Map<string, Set<string>>
  tabIdsByEntityId: Map<string, Set<string>>
}
const placementIndexes = new WeakMap<AppState['unifiedTabsByWorktree'], PlacementIndex>()
export function editorPlacementIndex(tabs: AppState['unifiedTabsByWorktree']): PlacementIndex {
  let index = placementIndexes.get(tabs)
  if (!index) {
    index = {
      tabById: new Map(),
      workspaceByTabId: new Map(),
      workspacesByEntityId: new Map(),
      tabIdsByEntityId: new Map()
    }
    for (const [workspaceId, rows] of Object.entries(tabs)) {
      for (const tab of rows) {
        index.tabById.set(tab.id, tab)
        index.workspaceByTabId.set(tab.id, workspaceId)
        if (!isEditorTabContentType(tab.contentType)) {
          continue
        }
        const tabIds = index.tabIdsByEntityId.get(tab.entityId) ?? new Set<string>()
        tabIds.add(tab.id)
        index.tabIdsByEntityId.set(tab.entityId, tabIds)
        const owners = index.workspacesByEntityId.get(tab.entityId) ?? new Set<string>()
        owners.add(workspaceId)
        index.workspacesByEntityId.set(tab.entityId, owners)
      }
    }
    placementIndexes.set(tabs, index)
  }
  return index
}
/** The file's owner plus every workspace its tabs are placed in, e.g. a child worktree's file in its parent folder. */
export function editorFileWorkspaces(
  tabs: AppState['unifiedTabsByWorktree'],
  fileId: string,
  ownerId: string
): Set<string> {
  return new Set([ownerId, ...(editorPlacementIndex(tabs).workspacesByEntityId.get(fileId) ?? [])])
}
export function editorTabWorkspace(
  tabs: AppState['unifiedTabsByWorktree'],
  tabId: string
): string | undefined {
  return editorPlacementIndex(tabs).workspaceByTabId.get(tabId)
}

export function editorOpenTabBarOrder(
  state: AppState,
  workspaceId: string,
  fileId: string
): Partial<AppState> {
  if (!state.tabBarOrderByWorktree) {
    return {}
  }
  const entities = [
    ...(state.tabsByWorktree[workspaceId] ?? []).map((tab) => tab.id),
    ...workspaceEditorFiles(state.openFiles, state.unifiedTabsByWorktree[workspaceId]).map(
      (file) => file.id
    ),
    ...(state.browserTabsByWorktree[workspaceId] ?? []).map((tab) => tab.id)
  ]
  const live = new Set(entities)
  const order = (state.tabBarOrderByWorktree[workspaceId] ?? []).filter((id) => live.has(id))
  const seen = new Set(order)
  for (const id of [...entities, fileId]) {
    if (!seen.has(id)) {
      order.push(id)
      seen.add(id)
    }
  }
  return { tabBarOrderByWorktree: { ...state.tabBarOrderByWorktree, [workspaceId]: order } }
}
