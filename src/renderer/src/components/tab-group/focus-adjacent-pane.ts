import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { FOCUS_TERMINAL_PANE_EVENT, type FocusTerminalPaneDetail } from '@/constants/terminal'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { readExpandedTabGroup } from '@/lib/workspace/tabs/pane-expansion'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { toggleWorkspacePaneExpansion } from './expanded-tab-group'
import { focusNonTerminalTab, isFocusableTabContent } from './focus-non-terminal-tab'
import { resolveTabGroupEdgesById } from './panel/tab-group-frame'

export function terminalPanesInLayoutOrder(tabId: string, panes: ManagedPane[]): ManagedPane[] {
  if (panes.length < 2) {
    return panes
  }
  const root = useAppStore.getState().terminalLayoutsByTabId[tabId]?.root
  const byLeaf = new Map<string, ManagedPane>(panes.map((pane) => [pane.leafId, pane]))
  const ordered = collectLeafIds(root)
    .map((id) => byLeaf.get(id))
    .filter((pane) => pane !== undefined)
  // The live panes can be ahead of a restored or remote layout.
  return ordered.length === panes.length ? ordered : panes
}

function splitTerminalEntryLeaf(
  terminalId: string,
  direction: 'next' | 'previous'
): string | undefined {
  const root = useAppStore.getState().terminalLayoutsByTabId[terminalId]?.root
  return root?.type === 'split' ? collectLeafIds(root).at(direction === 'next' ? 0 : -1) : undefined
}

function expandArrivingPane(worktreeId: string, tab: Tab, direction: 'next' | 'previous'): void {
  if (tab.contentType !== 'terminal') {
    toggleWorkspacePaneExpansion(worktreeId, tab.id)
    return
  }
  const leafId = splitTerminalEntryLeaf(tab.entityId, direction)
  if (leafId) {
    // Every group's front terminal is mounted, so its pane can expand before the split would show.
    window.dispatchEvent(
      new CustomEvent<FocusTerminalPaneDetail>(FOCUS_TERMINAL_PANE_EVENT, {
        detail: { tabId: tab.entityId, leafId, expandPane: true }
      })
    )
  }
  toggleWorkspacePaneExpansion(worktreeId, tab.entityId, { terminalLeaf: Boolean(leafId) })
}

// Walk the split tree without changing the selected tab in any group.
export function getAdjacentPaneFocus(
  worktreeId: string,
  source: { groupId: string } | { terminalId: string },
  direction: 'next' | 'previous',
  allTypes = false
): (() => void) | undefined {
  const state = useAppStore.getState()
  const layout = state.layoutByWorktree[worktreeId]
  if (layout?.type !== 'split') {
    return undefined
  }
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const ids = [...resolveTabGroupEdgesById(layout).keys()]
  const groupId = 'groupId' in source ? source.groupId : state.activeGroupIdByWorktree[worktreeId]
  const index = ids.indexOf(groupId)
  if (index === -1) {
    return undefined
  }
  const activeTab = (id: string) => {
    const active = groups.find((group) => group.id === id)?.activeTabId
    return tabs.find((tab) => tab.id === active && tab.groupId === id)
  }
  if ('terminalId' in source && activeTab(groupId)?.entityId !== source.terminalId) {
    return undefined
  }
  for (let step = 1; step < ids.length; step++) {
    const id = ids[(index + (direction === 'next' ? step : -step) + ids.length) % ids.length]
    const tab = activeTab(id)
    if (!tab) {
      continue
    }
    if (!allTypes && tab.contentType !== 'agent-session' && tab.contentType !== 'terminal') {
      continue
    }
    if (!isFocusableTabContent(tab.contentType)) {
      continue
    }
    return () => {
      // A rich editor holding focus suppresses the destination composer's focus request.
      if (allTypes && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
      if (readExpandedTabGroup(worktreeId)) {
        expandArrivingPane(worktreeId, tab, direction)
      }
      appStoreActions.focusGroup(worktreeId, id)
      if (tab.contentType !== 'terminal') {
        focusNonTerminalTab(worktreeId, tab)
        return
      }
      const layout = state.terminalLayoutsByTabId[tab.entityId]
      const entry = splitTerminalEntryLeaf(tab.entityId, direction)
      if (entry) {
        activateTabAndFocusPane(tab.entityId, entry, { collapseExpandedPane: true })
      } else {
        focusTerminalTabSurface(tab.entityId, layout?.activeLeafId)
      }
    }
  }
  return undefined
}
