import { useAppStore } from '@/store'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import '@/components/terminal-pane/layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { getPtyIdForPaneKey } from '../../../../lib/pane-manager/pane-layout/pane-key-pty-id'

import { getFirstTerminalTab } from '@/store/terminals/ownership/terminal-tab-owner-index'
import {
  recordPrunedPendingFinish,
  recordHookLaneDisabled,
  recordHookDispatchRefused
} from '@/attention/agent-finish-drop-breadcrumb'
import type {
  CoordinatorEntry,
  PaneCoordinatorLivenessSnapshot,
  StoreSnapshot
} from './agent-hook-completion-notification-types'

const emptyTerminalTabs: StoreSnapshot['tabsByWorktree'] = {}

function paneHasLivePty(paneKey: string): boolean {
  return getPtyIdForPaneKey(paneKey) !== null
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
  // Native hooks prove live status even before inactive-worktree PTY maps hydrate.
  return paneKeyHasUnsuppressedPtyHint(state, paneKey) || paneHasLivePty(paneKey)
}

export function deferUnavailableCompletion(
  paneKey: string,
  worktreeId: string,
  coordinator: CoordinatorEntry['coordinator'],
  enabled: boolean,
  retain: () => void
): boolean {
  if (!coordinator.canAnnounceCompletion()) {
    const reason = paneIsPlaced(paneKey) ? 'no-agent-evidence' : 'not-live'
    recordHookDispatchRefused('completion', reason, worktreeId, paneKey)
  } else if (!enabled) {
    recordHookLaneDisabled(worktreeId, paneKey)
  } else {
    return false
  }
  retain()
  return true
}

export function prunePaneCoordinators(
  coordinatorsByPaneKey: ReadonlyMap<string, CoordinatorEntry>,
  paneKeysRequiringFreshWorking: Set<string>,
  lastPrunedLivenessSnapshot: PaneCoordinatorLivenessSnapshot | null,
  disposeCoordinatorForPaneKey: (paneKey: string) => void
): PaneCoordinatorLivenessSnapshot | null {
  // Module-scoped coordinators outlive panes unless close/sleep liveness changes prune them.
  if (coordinatorsByPaneKey.size === 0 && paneKeysRequiringFreshWorking.size === 0) {
    return null
  }
  const state = useAppStore.getState()
  const livenessSnapshot: PaneCoordinatorLivenessSnapshot = {
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    terminalLayoutsByTabId: state.terminalLayoutsByTabId,
    suppressedPtyExitIds: state.suppressedPtyExitIds
  }
  if (
    lastPrunedLivenessSnapshot?.tabsByWorktree === livenessSnapshot.tabsByWorktree &&
    lastPrunedLivenessSnapshot.ptyIdsByTabId === livenessSnapshot.ptyIdsByTabId &&
    lastPrunedLivenessSnapshot.terminalLayoutsByTabId === livenessSnapshot.terminalLayoutsByTabId &&
    lastPrunedLivenessSnapshot.suppressedPtyExitIds === livenessSnapshot.suppressedPtyExitIds
  ) {
    return lastPrunedLivenessSnapshot
  }
  for (const [paneKey, entry] of coordinatorsByPaneKey) {
    if (entry.ownerWindowClosed) {
      if (!state.agentStatusByPaneKey.has(paneKey)) {
        disposeCoordinatorForPaneKey(paneKey)
      }
    } else if (!paneIsPlaced(paneKey)) {
      recordPrunedPendingFinish(entry.worktreeId, paneKey, entry.coordinator)
      disposeCoordinatorForPaneKey(paneKey)
    }
  }
  for (const paneKey of paneKeysRequiringFreshWorking) {
    if (
      !coordinatorsByPaneKey.get(paneKey)?.ownerWindowClosed &&
      !paneCanReceiveHookCompletion(paneKey)
    ) {
      paneKeysRequiringFreshWorking.delete(paneKey)
    }
  }
  if (coordinatorsByPaneKey.size === 0 && paneKeysRequiringFreshWorking.size === 0) {
    return null
  }
  return livenessSnapshot
}
