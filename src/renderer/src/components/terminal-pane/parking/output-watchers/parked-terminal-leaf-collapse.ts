import { useAppStore } from '@/store/index'
import { readLiveRuntimePaneTitles } from '@/store/keyed-subscriptions/live-tab-title-store'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { detachTerminalLayoutLeaf } from '@/lib/terminal/layout/terminal-layout-leaf-detach'
import {
  resolveTabTitleAfterPaneClose,
  shouldClearLaunchAgentForClosedPane
} from '../../layout/close/terminal-pane-close-identity'
import { releaseTerminalScrollIntentKey } from '../../../../lib/pane-manager/terminal-scroll/terminal-scroll-intent-key-store'
import { parkedWatchersByTabId } from './terminal-parked-watcher-registry'

/** Removes one leaf from a parked tab's stored layout; a no-op once the leaf is gone. */
export function collapseParkedTerminalLeaf(
  tabId: string,
  leafId: string,
  ptyId?: string,
  equalize?: boolean
): boolean {
  const state = useAppStore.getState()
  const layout = state.terminalLayoutsByTabId[tabId]
  const detached = detachTerminalLayoutLeaf(
    layout,
    leafId,
    equalize ?? state.settings?.terminalEqualizeSplits !== false
  )
  if (!detached) {
    return false
  }
  const worktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
  const terminalTab = worktreeId
    ? state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    : undefined
  if (shouldClearLaunchAgentForClosedPane(terminalTab, ptyId ?? layout?.ptyIdsByLeafId?.[leafId])) {
    state.clearTabLaunchAgent(tabId)
  }
  state.setTabLayout(tabId, detached.sourceLayout)
  releaseTerminalScrollIntentKey(leafId)
  const activeLeafId = detached.sourceLayout.activeLeafId
  const activePtyId = activeLeafId
    ? detached.sourceLayout.ptyIdsByLeafId?.[activeLeafId]
    : undefined
  const activePaneId = activePtyId
    ? (parkedWatchersByTabId.get(tabId)?.paneIdByPtyId.get(activePtyId) ?? null)
    : null
  state.updateTabTitle(
    tabId,
    resolveTabTitleAfterPaneClose(
      readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, tabId) ?? {},
      activePaneId
    )
  )
  return true
}
