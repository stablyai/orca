import { useMemo, useSyncExternalStore } from 'react'
import { useIndexShortcutHintPrefix } from '@/lib/keyboard/index-shortcut-hints'
import { tabNumberShortcutDigit } from '@/lib/keyboard/tab-number-shortcuts'
import { isFloatingWorkspacePanelFocused } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

const subscribeToNothing = (): (() => void) => () => {}

function subscribeFocus(listener: () => void): () => void {
  document.addEventListener('focusin', listener)
  document.addEventListener('focusout', listener)
  return () => {
    document.removeEventListener('focusin', listener)
    document.removeEventListener('focusout', listener)
  }
}

/** While the tab "select 1–9" hints show: the keys that reach this tab, if any. */
export function useTabShortcutKeys(tabId: string): string[] | undefined {
  const prefix = useIndexShortcutHintPrefix('tab.selectByIndex')
  // The digit jumps the floating workspace's tabs while it holds focus, so number those.
  const floatingFocused = useSyncExternalStore(
    prefix === null ? subscribeToNothing : subscribeFocus,
    () => prefix !== null && isFloatingWorkspacePanelFocused()
  )
  const digit = useAppStoreFieldsWhen(
    prefix !== null,
    [
      'activeGroupIdByWorktree',
      'activeView',
      'activeWorktreeId',
      'groupsByWorktree',
      'repos',
      'settings',
      'unifiedTabsByWorktree',
      'worktreesByRepo'
    ],
    (state) =>
      tabNumberShortcutDigit(
        state,
        tabId,
        floatingFocused ? FLOATING_TERMINAL_WORKTREE_ID : undefined
      ),
    undefined
  )
  return useMemo(() => (prefix && digit ? [...prefix, digit] : undefined), [prefix, digit])
}
