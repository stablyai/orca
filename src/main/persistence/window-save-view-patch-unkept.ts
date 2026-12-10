// Detects view/fact entries in unchanged workspaces that saveWorkspaceLayout would drop or normalize.

import { editorFileKey } from '../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  WindowViewRecord,
  WindowViewRecordMapName
} from '../../shared/workspace-layout/persistence/window-view-record'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-model'

export function markUnkeptKey(
  unkeptKeysByMap: Map<WindowViewRecordMapName, Set<string>>,
  mapName: WindowViewRecordMapName,
  key: string
): void {
  const keys = unkeptKeysByMap.get(mapName) ?? new Set<string>()
  keys.add(key)
  unkeptKeysByMap.set(mapName, keys)
}

function isMissingOrHasUnknownKey(
  sent: Record<string, unknown> | undefined,
  allowed: ReadonlySet<string>
): boolean {
  if (!sent) {
    return true
  }
  let count = 0
  for (const k in sent) {
    if (!Object.hasOwn(sent, k)) {
      continue
    }
    count += 1
    if (!allowed.has(k)) {
      return true
    }
  }
  return count === 0
}

function hasAnyPersistedGroup(workspace: WorkspaceLayout): boolean {
  for (const group of workspace.groups) {
    if (group.tabOrder.length > 0) {
      return true
    }
  }
  return false
}

function findPersistedGroup(
  workspace: WorkspaceLayout,
  groupId: string
): WorkspaceLayout['groups'][number] | undefined {
  for (const group of workspace.groups) {
    if (group.tabOrder.length > 0 && group.id === groupId) {
      return group
    }
  }
  return undefined
}

function collectPlacedTabIds(workspace: WorkspaceLayout): Set<string> {
  const placed = new Set<string>()
  for (const group of workspace.groups) {
    for (const tabId of group.tabOrder) {
      placed.add(tabId)
    }
  }
  return placed
}

export function collectUnkeptMapsForUnchangedWorkspace(
  key: string,
  workspace: WorkspaceLayout,
  record: WindowViewRecord,
  unkeptKeysByMap: Map<WindowViewRecordMapName, Set<string>>
): void {
  if (record.groups && Object.hasOwn(record.groups, key)) {
    const sentGroups = record.groups[key]
    if (!sentGroups || !hasAnyPersistedGroup(workspace)) {
      markUnkeptKey(unkeptKeysByMap, 'groups', key)
    } else {
      for (const groupId in sentGroups) {
        if (!Object.hasOwn(sentGroups, groupId)) {
          continue
        }
        const selection = sentGroups[groupId]!
        const group = findPersistedGroup(workspace, groupId)
        if (!group) {
          markUnkeptKey(unkeptKeysByMap, 'groups', key)
          break
        }
        const order = group.tabOrder
        if (
          (selection.activeTabId !== null && !order.includes(selection.activeTabId)) ||
          (selection.recentTabIds && selection.recentTabIds.some((tabId) => !order.includes(tabId)))
        ) {
          markUnkeptKey(unkeptKeysByMap, 'groups', key)
          break
        }
      }
    }
  }

  let placedTabIds: Set<string> | null = null
  const getPlacedTabIds = (): Set<string> => (placedTabIds ??= collectPlacedTabIds(workspace))
  const singleGroupOrder = workspace.groups.length === 1 ? workspace.groups[0]!.tabOrder : null

  if (record.lastFocusedAt && Object.hasOwn(record.lastFocusedAt, key)) {
    const sent = record.lastFocusedAt[key]
    if (singleGroupOrder) {
      let count = 0
      let invalid = !sent
      if (sent) {
        for (const k in sent) {
          if (!Object.hasOwn(sent, k)) {
            continue
          }
          count += 1
          if (!singleGroupOrder.includes(k)) {
            invalid = true
            break
          }
        }
      }
      if (invalid || count === 0) {
        markUnkeptKey(unkeptKeysByMap, 'lastFocusedAt', key)
      }
    } else if (isMissingOrHasUnknownKey(sent, getPlacedTabIds())) {
      markUnkeptKey(unkeptKeysByMap, 'lastFocusedAt', key)
    }
  }

  if (record.editorDrafts && Object.hasOwn(record.editorDrafts, key)) {
    const sent = record.editorDrafts[key]
    const fileKeys = new Set((workspace.editorFiles ?? []).map((file) => editorFileKey(file)))
    if (
      isMissingOrHasUnknownKey(sent, fileKeys) ||
      Object.values(sent!).some(
        (draft) =>
          draft.dirtyDraftContent === undefined && draft.lastKnownDiskSignature === undefined
      )
    ) {
      markUnkeptKey(unkeptKeysByMap, 'editorDrafts', key)
    }
  }

  if (record.tabLabels && Object.hasOwn(record.tabLabels, key)) {
    const placed = getPlacedTabIds()
    const nonTerminalPlaced = new Set<string>()
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal' && placed.has(tab.id)) {
        nonTerminalPlaced.add(tab.id)
      }
    }
    if (isMissingOrHasUnknownKey(record.tabLabels[key], nonTerminalPlaced)) {
      markUnkeptKey(unkeptKeysByMap, 'tabLabels', key)
    }
  }

  if (record.browserTabs && Object.hasOwn(record.browserTabs, key)) {
    const browserIds = new Set((workspace.browserTabs ?? []).map((tab) => tab.id))
    if (isMissingOrHasUnknownKey(record.browserTabs[key], browserIds)) {
      markUnkeptKey(unkeptKeysByMap, 'browserTabs', key)
    }
  }

  if (record.panes) {
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal' || !Object.hasOwn(record.panes, tab.entityId)) {
        continue
      }
      const sent = record.panes[tab.entityId]
      const root = tab.panes.root
      if (root?.type === 'leaf') {
        if (
          !sent ||
          (sent.activeLeafId !== null && sent.activeLeafId !== root.leafId) ||
          (sent.expandedLeafId !== null && sent.expandedLeafId !== root.leafId)
        ) {
          markUnkeptKey(unkeptKeysByMap, 'panes', tab.entityId)
        }
        continue
      }
      const leafIds = new Set(collectLayoutLeafIdsInOrder(root))
      if (
        !sent ||
        (sent.activeLeafId !== null && !leafIds.has(sent.activeLeafId)) ||
        (sent.expandedLeafId !== null && !leafIds.has(sent.expandedLeafId))
      ) {
        markUnkeptKey(unkeptKeysByMap, 'panes', tab.entityId)
      }
    }
  }

  if (record.scrollback && !unkeptKeysByMap.has('scrollback')) {
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal') {
        continue
      }
      const root = tab.panes.root
      if (root?.type === 'leaf') {
        if (Object.hasOwn(record.scrollback, root.leafId)) {
          const sent = record.scrollback[root.leafId]
          if (!sent || (sent.buffer === undefined && sent.scrollbackRef === undefined)) {
            markUnkeptKey(unkeptKeysByMap, 'scrollback', root.leafId)
            break
          }
        }
        continue
      }
      for (const leafId of collectLayoutLeafIdsInOrder(root)) {
        if (!Object.hasOwn(record.scrollback, leafId)) {
          continue
        }
        const sent = record.scrollback[leafId]
        if (!sent || (sent.buffer === undefined && sent.scrollbackRef === undefined)) {
          markUnkeptKey(unkeptKeysByMap, 'scrollback', leafId)
          break
        }
      }
    }
  }
}
