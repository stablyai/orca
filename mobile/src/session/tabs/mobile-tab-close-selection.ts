import { desktopTabKey } from './mobile-session-tab-rows'

type BulkClosableTab = {
  id: string
  type?: string
  parentTabId?: string
  isDirty?: boolean
  isPinned?: boolean
}

export function canBulkCloseTab(tab: BulkClosableTab, anchorKey: string): boolean {
  return desktopTabKey(tab) !== anchorKey && tab.isDirty !== true && tab.isPinned !== true
}

// Skip dirty documents during bulk close because mobile has no save prompt to protect unsaved edits.
export function selectBulkCloseTabs<T extends BulkClosableTab>(
  tabs: readonly T[],
  anchorTabId: string
): T[] {
  const anchor = tabs.find((tab) => tab.id === anchorTabId)
  if (!anchor) {
    return []
  }
  const anchorKey = desktopTabKey(anchor)
  return tabs.filter((tab) => canBulkCloseTab(tab, anchorKey))
}
