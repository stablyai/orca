import { listenForAppShortcuts } from '@/hooks/app-commands/keyboard-double-tap-reader'
import type { KeybindingInput } from '#shared/keybindings/types'
import { useAppStore } from '@/store'
import { focusedTabSelectionKey } from '@/store/slices/tabs/focused-tab-selection-key'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'

const retryButton = () => document.querySelector('[data-chunk-recovery="sidebar.worktree-list"]')

export function watchHeldRename(cancel: () => void): () => void {
  return watchPendingSidebarRename(retryButton, cancel)
}

// Only a rename can transfer focus when the lazy row eventually mounts.
export function watchPendingSidebarRename(root: () => Node | null, cancel: () => void): () => void {
  const menu = document.activeElement?.closest('[role="menu"]')
  const cancelOutside = ({ target, type }: Event): void => {
    if (
      target instanceof Node &&
      !menu?.contains(target) &&
      !(menu && type === 'focusin' && target === document.body) &&
      !root()?.contains(target)
    ) {
      cancel()
    }
  }
  const onKeyDown = ({ key, target }: KeyboardEvent): void => {
    if ((key === 'Enter' || key === ' ') && target && target === retryButton()) {
      return
    }
    cancel()
  }
  const ui = ['activeView', 'activeModal', 'sidebarOpen', 'sidebarBody'] as const
  const ids = ['activeWorkspaceKey', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'] as const
  const unsubscribe = subscribeAppStoreKeys(
    [...ui, ...ids, 'activeTabId', 'activeTabType', 'activeFileId', 'activeBrowserTabId'],
    cancel
  )
  const readSelection = () => {
    const state = useAppStore.getState()
    const key = state.activeWorkspaceKey ?? state.activeWorktreeId
    return key && focusedTabSelectionKey(state, normalizeWorkspaceSessionKeyToWorkspaceId(key))
  }
  const selection = readSelection()
  const checkTabs = () => {
    if (readSelection() !== selection) {
      cancel()
    }
  }
  const stopTabs = subscribeAppStoreKeys(['groupsByWorktree', 'activeGroupIdByWorktree'], checkTabs)
  const stopInput = watchSidebarInput(cancel, onKeyDown, cancelOutside)
  return () => {
    unsubscribe()
    stopTabs()
    stopInput()
  }
}

export function watchSidebarInput(
  cancel: () => void,
  onKeyDown: (event: KeyboardEvent, input: KeybindingInput) => void = cancel,
  cancelOutside: (event: Event) => void = cancel
): () => void {
  const stopListening = listenForAppShortcuts(onKeyDown, { first: true })
  window.addEventListener('beforeinput', cancel, true)
  document.addEventListener('focusin', cancelOutside, true)
  document.addEventListener('pointerdown', cancelOutside, true)
  return () => {
    stopListening()
    window.removeEventListener('beforeinput', cancel, true)
    document.removeEventListener('focusin', cancelOutside, true)
    document.removeEventListener('pointerdown', cancelOutside, true)
  }
}
