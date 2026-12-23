import { desktopTabKey } from './mobile-session-tab-rows'

type BulkClosableTab = {
  id: string
  type?: string
  parentTabId?: string
  isDirty?: boolean
  isPinned?: boolean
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
  return tabs.filter(
    (tab) => desktopTabKey(tab) !== anchorKey && tab.isDirty !== true && tab.isPinned !== true
  )
}
