import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'

type OwnListTabBarEntry = {
  browserPageId: string
  unifiedTabId?: string
  color?: string | null
  isPinned?: boolean
}

/** Adds tab-bar metadata to own-list rows without accepting entries for pages outside that list. */
export function withOwnListTabBarProps(
  tabs: readonly BrowserTabInfo[],
  barEntries: readonly OwnListTabBarEntry[]
): BrowserTabInfo[] {
  const byPage = new Map(barEntries.map((entry) => [entry.browserPageId, entry]))
  return tabs.map((tab) => {
    const entry = byPage.get(tab.browserPageId)
    if (!entry) {
      return tab
    }
    return {
      ...tab,
      ...(tab.unifiedTabId === undefined && entry.unifiedTabId
        ? { unifiedTabId: entry.unifiedTabId }
        : {}),
      ...(tab.color === undefined && entry.color !== undefined ? { color: entry.color } : {}),
      ...(tab.isPinned === undefined && entry.isPinned !== undefined
        ? { isPinned: entry.isPinned }
        : {})
    }
  })
}
