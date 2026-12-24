import { useIndexShortcutHintVisible } from '@/lib/keyboard/index-shortcut-hints'
import { tabNumberShortcutDigit } from '@/lib/keyboard/tab-number-shortcuts'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** While the tab "select 1–9" modifiers are held: the digit that reaches this tab, if any. */
export function useTabShortcutDigit(tabId: string): string | undefined {
  const visible = useIndexShortcutHintVisible('tab.selectByIndex')
  return useAppStoreFieldsWhen(
    visible,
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
    (state) => tabNumberShortcutDigit(state, tabId),
    undefined
  )
}
