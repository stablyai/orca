import { useMemo } from 'react'
import { useIndexShortcutHintPrefix } from '@/lib/keyboard/index-shortcut-hints'
import { tabNumberShortcutDigit } from '@/lib/keyboard/tab-number-shortcuts'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** While the tab "select 1–9" hints show: the keys that reach this tab, if any. */
export function useTabShortcutKeys(tabId: string): string[] | undefined {
  const prefix = useIndexShortcutHintPrefix('tab.selectByIndex')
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
    (state) => tabNumberShortcutDigit(state, tabId),
    undefined
  )
  return useMemo(() => (prefix && digit ? [...prefix, digit] : undefined), [prefix, digit])
}
