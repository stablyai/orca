import { notifyMenuTerminalSurface } from './terminal-menu-handoff'
import type { AppState } from '@/store/types'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'

type MenuTerminalSelectionStore = {
  read: () => AppState
  subscribeKeys: (keys: readonly (keyof AppState)[], listener: () => void) => () => void
}

const SEAM_FLOATING_TERMINAL_FIELDS = [
  'activeGroupIdByWorktree',
  'groupsByWorktree',
  'unifiedTabsByWorktree'
] as const
const SEAM_ACTIVE_TERMINAL_FIELDS = ['activeWorktreeId', 'activeTabType', 'activeTabId'] as const

let selectionStore: MenuTerminalSelectionStore | null = null

export function registerMenuTerminalSelectionStore(store: MenuTerminalSelectionStore): void {
  selectionStore = store
}

function activeTerminalIdFromState(state: AppState, worktreeId?: string): string | null {
  if (worktreeId && isFloatingWorkspaceId(worktreeId)) {
    const tab = selectActiveTabForWorktree(state, worktreeId)
    return tab?.contentType === 'terminal' ? tab.entityId : null
  }
  if (worktreeId && worktreeId !== state.activeWorktreeId) {
    return null
  }
  return state.activeTabType === 'terminal' ? state.activeTabId : null
}

export function activeTerminalId(worktreeId?: string): string | null {
  if (!selectionStore) {
    return null
  }
  return activeTerminalIdFromState(selectionStore.read(), worktreeId)
}

const menuSelections = new Set<string>()

export function isMenuTerminalSelection(tabId: string): boolean {
  return menuSelections.has(tabId)
}

// Cancellation revokes delivery, but the selected tab still must not autofocus until another selection.
export function trackMenuTerminalSelection(
  worktreeId: string | undefined,
  tabId: string | undefined,
  signal?: AbortSignal,
  onSelected?: (id: string) => void
): () => void {
  if (!selectionStore) {
    return () => {}
  }
  const previous = activeTerminalId(worktreeId)
  let selected: string | null = null
  const stop = selectionStore.subscribeKeys(
    isFloatingWorkspaceId(worktreeId) ? SEAM_FLOATING_TERMINAL_FIELDS : SEAM_ACTIVE_TERMINAL_FIELDS,
    update
  )

  function update(): void {
    const active = activeTerminalId(worktreeId)
    if (selected) {
      if (active !== selected) {
        menuSelections.delete(selected)
        stop()
        notifyMenuTerminalSurface(selected)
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
      onSelected?.(active)
      onSelected = undefined
    }
  }
  signal?.addEventListener('abort', stop, { once: true })
  update()
  if (!signal && !selected) {
    stop()
  }
  return () => {
    if (!selected) {
      signal?.removeEventListener('abort', stop)
      stop()
    }
  }
}
