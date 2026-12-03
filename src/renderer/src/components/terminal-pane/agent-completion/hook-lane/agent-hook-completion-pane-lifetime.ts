import { useAppStore } from '@/store'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import '@/components/terminal-pane/layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { getPtyIdForPaneKey } from '../../../../lib/pane-manager/pane-layout/pane-key-pty-id'
import {
  hasRuntimeBackedWorktreeAttribution,
  isAgentStatusForRecentlyClosedTab
} from '@/hooks/ipc-events/agent-status/agent-status-routing'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'

import { getFirstTerminalTab } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { StoreSnapshot } from './agent-hook-completion-notification-types'

const emptyTerminalTabs: StoreSnapshot['tabsByWorktree'] = {}

function paneHasLivePty(paneKey: string): boolean {
  return getPtyIdForPaneKey(paneKey) !== null
}

function isPlacedTabLeaf(state: StoreSnapshot, tabId: string, leafId: string): boolean {
  const root = state.terminalLayoutsByTabId?.[tabId]?.root
  return !root || collectLayoutLeafIdsInOrder(root).includes(leafId)
}

export function paneHasRuntimeBackedWorktreeStatus(
  state: StoreSnapshot,
  paneKey: string,
  expectedWorktreeId?: string
): boolean {
  if (state.recentlyClosedAgentStatusTabIds && isAgentStatusForRecentlyClosedTab(state, paneKey)) {
    return false
  }
  const entry = state.agentStatusByPaneKey?.get(paneKey)
  if (!entry || entry.paneSleep !== undefined) {
    return false
  }
  if (!entry.worktreeId || !hasRuntimeBackedWorktreeAttribution(entry)) {
    return false
  }
  if (expectedWorktreeId !== undefined && entry.worktreeId !== expectedWorktreeId) {
    return false
  }
  const worktreesByRepo = selectWorktreesByRepo(state)
  return Boolean(worktreesByRepo && getIndexedWorktreeMap(worktreesByRepo).has(entry.worktreeId))
}

export function paneHasLiveHookOwner(paneKey: string): boolean {
  const state = useAppStore.getState()
  const pane = parsePaneKey(paneKey)
  if (!pane) {
    return false
  }
  const tab = getFirstTerminalTab(state.tabsByWorktree ?? emptyTerminalTabs, pane.tabId)
  if (tab) {
    return isPlacedTabLeaf(state, pane.tabId, pane.leafId)
  }
  // Paired/remote launches can emit hook status before this window ever mounts their terminal tab.
  return paneHasRuntimeBackedWorktreeStatus(state, paneKey)
}

export function paneCanReceiveHookCompletion(paneKey: string): boolean {
  const state = useAppStore.getState()
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return paneHasLivePty(paneKey)
  }
  const tab = getFirstTerminalTab(state.tabsByWorktree ?? emptyTerminalTabs, parsed.tabId)
  if (tab) {
    if (!isPlacedTabLeaf(state, parsed.tabId, parsed.leafId)) {
      return paneHasLivePty(paneKey)
    }
    const leafPtyId = state.terminalLayoutsByTabId?.[parsed.tabId]?.ptyIdsByLeafId?.[parsed.leafId]
    // Sleep/shutdown preserves tabs but suppresses PTYs; absent hints remain valid during inactive-worktree hydration.
    const ptyHints = [tab.ptyId, leafPtyId].filter((ptyId): ptyId is string => Boolean(ptyId))
    const hasUnsuppressedHint =
      ptyHints.length === 0 || ptyHints.some((ptyId) => !state.suppressedPtyExitIds?.[ptyId])
    return hasUnsuppressedHint || paneHasLivePty(paneKey)
  }
  return paneHasLivePty(paneKey) || paneHasRuntimeBackedWorktreeStatus(state, paneKey)
}
