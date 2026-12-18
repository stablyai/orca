import { useAppStore } from '@/store/index'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'

export function activeTerminalId(worktreeId?: string): string | null {
  const state = useAppStore.getState()
  if (worktreeId && isFloatingWorkspaceId(worktreeId)) {
    const tab = selectActiveTabForWorktree(state, worktreeId)
    return tab?.contentType === 'terminal' ? tab.entityId : null
  }
  if (worktreeId && worktreeId !== state.activeWorktreeId) {
    return null
  }
  return state.activeTabType === 'terminal' ? state.activeTabId : null
}

const menuSelections = new Set<string>()

export function isMenuTerminalSelection(tabId: string): boolean {
  return menuSelections.has(tabId)
}

// Cancellation revokes delivery, but the selected tab still must not autofocus until another selection.
export function trackMenuTerminalSelection(
  worktreeId: string | undefined,
  tabId: string | undefined,
  signal?: AbortSignal
): () => string | null {
  const previous = activeTerminalId(worktreeId)
  let selected: string | null = null
  const stop = isFloatingWorkspaceId(worktreeId)
    ? subscribeAppStoreKeys(
        ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
        update
      )
    : subscribeAppStoreKeys(['activeWorktreeId', 'activeTabType', 'activeTabId'], update)

  function update(): void {
    const active = activeTerminalId(worktreeId)
    if (selected) {
      if (active !== selected) {
        menuSelections.delete(selected)
        stop()
      }
      return
    }
    if (active && (tabId ? active === tabId : active !== previous)) {
      signal?.removeEventListener('abort', stop)
      selected = active
      if (menuSelections.has(active)) {
        stop()
      } else {
        menuSelections.add(active)
      }
    }
  }
  signal?.addEventListener('abort', stop, { once: true })
  update()
  if (!signal && !selected) {
    stop()
  }
  return () => selected
}
