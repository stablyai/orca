import {
  focusTerminalTabSurface,
  reserveTerminalFocus
} from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { useAppStore } from '@/store/index'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'

export type MenuFocusAction = (options: {
  request: AbortController
  shouldFocus: () => boolean
}) => void
export type ReservedMenuFocus = { request: AbortController; focus: MenuFocusAction }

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

export function focusMenuTerminal(
  tabId: string,
  worktreeId: string | undefined,
  { request, shouldFocus }: Parameters<MenuFocusAction>[0]
): void {
  const leaf = useAppStore.getState().terminalLayoutsByTabId[tabId]?.activeLeafId
  focusTerminalTabSurface(tabId, leaf, {
    request,
    shouldFocus: () => activeTerminalId(worktreeId) === tabId && shouldFocus()
  })
}

export function reserveMenuTerminalFocus(tabId: string, worktreeId?: string): ReservedMenuFocus {
  return {
    request: reserveTerminalFocus(),
    focus: (options) => focusMenuTerminal(tabId, worktreeId, options)
  }
}
