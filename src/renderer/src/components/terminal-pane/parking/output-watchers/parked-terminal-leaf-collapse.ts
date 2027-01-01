import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import {
  removeLayoutLeaf,
  samePanesIgnoringRatios
} from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { appStoreActions } from '@/store/actions'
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

// A runtime close can arrive after its PTY exit. Only reconcile the unchanged result of that exit.
const parkedExits = new WeakMap<
  TerminalPaneLayoutNode,
  { tabId: string; leafId: string; before: TerminalPaneLayoutNode; equalize: boolean }
>()

/** Returns true only for the first removal, so the caller retires the pane exactly once. */
export function collapseParkedTerminalLeaf(
  tabId: string,
  leafId: string,
  ptyId?: string,
  equalize?: boolean
): boolean {
  const state = useAppStore.getState()
  const layout = state.terminalLayoutsByTabId[tabId]
  const balance = equalize ?? state.settings?.terminalEqualizeSplits !== false
  if (layout?.root && equalize !== undefined) {
    const exit = parkedExits.get(layout.root)
    if (exit?.tabId === tabId && exit.leafId === leafId) {
      parkedExits.delete(layout.root)
      if (exit.equalize !== equalize) {
        const root = removeLayoutLeaf(exit.before, leafId, equalize)
        if (root && samePanesIgnoringRatios(root, layout.root)) {
          appStoreActions.setTabLayout(tabId, { ...layout, root })
        }
      }
      return false
    }
  }
  const detached = detachTerminalLayoutLeaf(layout, leafId, balance)
  if (!detached) {
    return false
  }
  if (layout?.root) {
    parkedExits.delete(layout.root)
    if (ptyId && detached.sourceLayout.root?.type === 'split') {
      parkedExits.set(detached.sourceLayout.root, {
        tabId,
        leafId,
        before: layout.root,
        equalize: balance
      })
    }
  }
  const worktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
  const terminalTab = worktreeId
    ? state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    : undefined
  if (shouldClearLaunchAgentForClosedPane(terminalTab, ptyId ?? layout?.ptyIdsByLeafId?.[leafId])) {
    appStoreActions.clearTabLaunchAgent(tabId, leafId)
  }
  appStoreActions.setTabLayout(tabId, detached.sourceLayout)
  releaseTerminalScrollIntentKey(leafId)
  const activeLeafId = detached.sourceLayout.activeLeafId
  const activePtyId = activeLeafId
    ? detached.sourceLayout.ptyIdsByLeafId?.[activeLeafId]
    : undefined
  const activePaneId = activePtyId
    ? (parkedWatchersByTabId.get(tabId)?.paneIdByPtyId.get(activePtyId) ?? null)
    : null
  appStoreActions.updateTabTitle(
    tabId,
    resolveTabTitleAfterPaneClose(
      readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, tabId) ?? {},
      activePaneId
    )
  )
  return true
}
