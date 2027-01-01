import { create } from 'zustand'
import type { PaneExpansion } from '@/components/pane-header/PaneExpandAndClose'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys, useAppStoreEntry } from '@/store/use-app-store-keys'
import { resolveTabGroupEdgesById } from './panel/tab-group-frame'

type Expansion = { worktreeId: string; groupId: string; visibleTabId: string; restore: () => void }
const useExpansion = create<Expansion | null>(() => null)

export function useExpandedTabGroup(worktreeId: string): string | undefined {
  return useExpansion((current) =>
    current?.worktreeId === worktreeId ? current.groupId : undefined
  )
}

export function useWorkspacePaneExpansion(
  worktreeId: string,
  visibleTabId: string | undefined
): PaneExpansion | undefined {
  const split = useAppStoreEntry(
    'layoutByWorktree',
    visibleTabId ? worktreeId : null,
    (layout) => layout?.type === 'split'
  )
  const expanded = useExpansion(
    (current) => current?.worktreeId === worktreeId && current.visibleTabId === visibleTabId
  )
  return split && visibleTabId
    ? {
        expanded,
        toggle: () => toggleWorkspacePaneExpansion(worktreeId, visibleTabId, { returnFocus: true })
      }
    : undefined
}

// Keep the shared layout untouched. Switching tabs, groups or workspaces restores the split.
export function toggleWorkspacePaneExpansion(
  worktreeId: string,
  visibleTabId: string,
  { returnFocus, terminalLeaf }: { returnFocus?: boolean; terminalLeaf?: boolean } = {}
): boolean {
  const tab = useAppStore
    .getState()
    .unifiedTabsByWorktree[worktreeId]?.find((candidate) =>
      candidate.contentType === 'terminal'
        ? candidate.entityId === visibleTabId
        : candidate.contentType === 'agent-session' && candidate.id === visibleTabId
    )
  if (!tab) {
    return false
  }
  const { groupId, id: tabId } = tab
  const terminal = tab.contentType === 'terminal'
  const available = () => {
    const state = useAppStore.getState()
    const layout = state.layoutByWorktree[worktreeId]
    return (
      layout?.type === 'split' &&
      (!terminal ||
        (terminalLeaf
          ? state.expandedPaneByTabId[visibleTabId]
          : !state.canExpandPaneByTabId[visibleTabId])) &&
      resolveTabGroupEdgesById(layout).has(groupId) &&
      state.groupsByWorktree[worktreeId]?.some(
        (group) => group.id === groupId && group.activeTabId === tabId
      )
    )
  }
  if (!available()) {
    return false
  }
  const current = useExpansion.getState()
  const alreadyExpanded =
    current?.worktreeId === worktreeId && current.visibleTabId === visibleTabId
  if (terminalLeaf && alreadyExpanded) {
    return true
  }
  current?.restore()
  if (!alreadyExpanded) {
    appStoreActions.focusGroup(worktreeId, groupId)
    const activeWorkspace = useAppStore.getState().activeWorktreeId
    const restore = () => {
      unsubscribe()
      useExpansion.setState(null, true)
    }
    const unsubscribe = subscribeAppStoreKeys(
      [
        'activeWorktreeId',
        'activeGroupIdByWorktree',
        'groupsByWorktree',
        'layoutByWorktree',
        'canExpandPaneByTabId',
        'expandedPaneByTabId'
      ],
      () => {
        const state = useAppStore.getState()
        if (
          state.activeWorktreeId !== activeWorkspace ||
          state.activeGroupIdByWorktree[worktreeId] !== groupId ||
          !available()
        ) {
          restore()
        }
      }
    )
    useExpansion.setState({ worktreeId, groupId, visibleTabId, restore }, true)
  }
  if (returnFocus) {
    if (terminal) {
      focusTerminalTabSurface(visibleTabId)
    } else {
      requestNativeChatComposerFocus(tabId)
    }
  }
  return true
}
