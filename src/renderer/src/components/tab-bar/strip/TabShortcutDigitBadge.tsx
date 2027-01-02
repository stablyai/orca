import React from 'react'
import { IndexShortcutBadge } from '@/components/ui/IndexShortcutBadge'
import { useTabShortcutKeys } from './use-tab-shortcut-digit'

/** Inside a tab's strip slot: the keys of the "select tab 1–9" shortcut that reaches it, while its hints show. */
export function TabShortcutDigitBadge({ tabId }: { tabId: string }): React.JSX.Element | null {
  return <IndexShortcutBadge keys={useTabShortcutKeys(tabId)} />
}
