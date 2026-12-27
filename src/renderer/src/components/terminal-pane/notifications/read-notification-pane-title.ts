import { FIRST_PANE_ID } from '../../../../../shared/workspace-layout/pane-key'
import {
  isTerminalLeafId,
  parsePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  collectRuntimePaneLeafIds,
  liveSlotIdsAreDense,
  resolveRuntimePaneTitleLeafId,
  resolveRuntimePaneTitleLeafIdFromSparseSlots
} from '../../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import { resolveTerminalTabTitle } from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { AppState } from '../../../store/types'
import { readLiveRuntimePaneTitles } from '../../../store/keyed-subscriptions/live-tab-title-store'
import {
  getFirstTerminalTab,
  terminalTabHasOwnerOutside
} from '../../../store/terminals/ownership/terminal-tab-owner-index'
import { findRegisteredTerminalTab } from '../../../runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'

export function readNotificationSessionName(
  state: AppState,
  worktreeId: string,
  paneKey: string | undefined
): string | undefined {
  const parsed = paneKey ? parsePaneKey(paneKey) : null
  if (!parsed || terminalTabHasOwnerOutside(state.tabsByWorktree, parsed.tabId, worktreeId)) {
    return undefined
  }
  const tab = getFirstTerminalTab(state.tabsByWorktree, parsed.tabId)
  if (!tab) {
    return undefined
  }
  const layout = state.terminalLayoutsByTabId[parsed.tabId]
  return layout?.titlesByLeafId?.[parsed.leafId]?.trim() || tab.customTitle?.trim() || undefined
}

function resolvePaneTitleForLeaf(
  state: AppState,
  worktreeId: string,
  tabId: string,
  leafId: string
): string | null {
  const paneTitles = readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, tabId)
  if (!paneTitles) {
    return null
  }
  const entries = Object.entries(paneTitles)
  const direct = entries.find(([runtimePaneId]) => runtimePaneId === leafId)
  if (direct) {
    return direct[1] || null
  }
  const manager = findRegisteredTerminalTab(tabId, worktreeId)?.tab.getManager()
  if (manager) {
    const numericPaneId = manager.getNumericIdForLeaf(leafId)
    return numericPaneId != null && Object.hasOwn(paneTitles, numericPaneId)
      ? paneTitles[numericPaneId] || null
      : null
  }
  const layout = state.terminalLayoutsByTabId[tabId]
  const leafIds = collectRuntimePaneLeafIds(layout?.root)
  const liveSlotIds = entries
    .map(([runtimePaneId]) => Number(runtimePaneId))
    .filter((id) => Number.isInteger(id) && id >= FIRST_PANE_ID)
    .sort((a, b) => a - b)
  const liveSlotsAreDense = liveSlotIdsAreDense(liveSlotIds, leafIds.length)
  const ptyIds = state.ptyIdsByTabId[tabId] ?? []
  for (const [runtimePaneId, title] of entries) {
    if (isTerminalLeafId(runtimePaneId)) {
      continue
    }
    const numericPaneId = Number(runtimePaneId)
    if (!Number.isInteger(numericPaneId)) {
      continue
    }
    const resolvedLeafId =
      numericPaneId < FIRST_PANE_ID
        ? (leafIds[-numericPaneId - 1] ?? null)
        : (resolveRuntimePaneTitleLeafIdFromSparseSlots({
            layout,
            paneId: numericPaneId,
            liveSlotIds,
            ptyIds
          }) ?? (liveSlotsAreDense ? resolveRuntimePaneTitleLeafId(layout, runtimePaneId) : null))
    if (resolvedLeafId === leafId) {
      return title || null
    }
  }
  if (!layout?.root && entries.length === 1) {
    return entries[0][1] || null
  }
  return null
}

/** The pane's live title, as the sidebar names it: a single-pane tab falls back to its tab title. */
export function readNotificationPaneTitle(
  state: AppState,
  worktreeId: string,
  paneKey: string | undefined
): string | null {
  const parsed = paneKey ? parsePaneKey(paneKey) : null
  if (!parsed) {
    return null
  }
  const resolved = resolvePaneTitleForLeaf(state, worktreeId, parsed.tabId, parsed.leafId)
  if (resolved) {
    return resolved
  }
  const layout = state.terminalLayoutsByTabId[parsed.tabId]
  if (layout?.root && layout.root.type !== 'leaf') {
    return null
  }
  const tab = getFirstTerminalTab(state.tabsByWorktree, parsed.tabId)
  if (!tab) {
    return null
  }
  return resolveTerminalTabTitle(tab, state.settings?.tabAutoGenerateTitle === true)
}
