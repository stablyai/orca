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

function paneHasRuntimeBackedWorktreeStatus(state: StoreSnapshot, paneKey: string): boolean {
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
  const worktreesByRepo = selectWorktreesByRepo(state)
  return Boolean(worktreesByRepo && getIndexedWorktreeMap(worktreesByRepo).has(entry.worktreeId))
}

export function paneIsPlaced(paneKey: string): boolean {
  const state = useAppStore.getState()
  const pane = parsePaneKey(paneKey)
  if (!pane || !getFirstTerminalTab(state.tabsByWorktree ?? emptyTerminalTabs, pane.tabId)) {
    return false
  }
  const root = state.terminalLayoutsByTabId?.[pane.tabId]?.root
  return !root || collectLayoutLeafIdsInOrder(root).includes(pane.leafId)
}

export function paneHasLiveHookOwner(paneKey: string): boolean {
  const state = useAppStore.getState()
  const pane = parsePaneKey(paneKey)
  if (!pane) {
    return false
  }
  const tab = getFirstTerminalTab(state.tabsByWorktree ?? emptyTerminalTabs, pane.tabId)
  if (tab) {
    const root = state.terminalLayoutsByTabId?.[pane.tabId]?.root
    return !root || collectLayoutLeafIdsInOrder(root).includes(pane.leafId)
  }
  // Paired/remote launches can emit hook status before this window ever mounts their terminal tab.
  return paneHasRuntimeBackedWorktreeStatus(state, paneKey)
}

function paneKeyHasUnsuppressedPtyHint(state: StoreSnapshot, paneKey: string): boolean {
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return false
  }
  const tab = getFirstTerminalTab(state.tabsByWorktree ?? emptyTerminalTabs, parsed.tabId)
  if (!tab) {
    return false
  }
  const layout = state.terminalLayoutsByTabId?.[parsed.tabId]
  if (layout?.root && !collectLayoutLeafIdsInOrder(layout.root).includes(parsed.leafId)) {
    return false
  }
  const leafPtyId = layout?.ptyIdsByLeafId?.[parsed.leafId]
  // Sleep/shutdown preserves tabs but suppresses PTYs; absent hints remain valid during inactive-worktree hydration.
  const ptyHints = [tab.ptyId, leafPtyId].filter((ptyId): ptyId is string => Boolean(ptyId))
  return ptyHints.length === 0 || ptyHints.some((ptyId) => !state.suppressedPtyExitIds?.[ptyId])
}

export function paneCanReceiveHookCompletion(paneKey: string): boolean {
  const state = useAppStore.getState()
  const parsed = parsePaneKey(paneKey)
  const tab = parsed
    ? getFirstTerminalTab(state.tabsByWorktree ?? emptyTerminalTabs, parsed.tabId)
    : undefined
  if (tab) {
    // Native hooks prove live status even before inactive-worktree PTY maps hydrate.
    return paneKeyHasUnsuppressedPtyHint(state, paneKey) || paneHasLivePty(paneKey)
  }
  return paneHasLivePty(paneKey) || paneHasRuntimeBackedWorktreeStatus(state, paneKey)
}
