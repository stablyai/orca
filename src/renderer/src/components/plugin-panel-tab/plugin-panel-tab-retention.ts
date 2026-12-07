import {
  PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS,
  PLUGIN_PANEL_RETAIN_LIMIT
} from '../right-sidebar/plugin-panels/plugin-panel-retention'

/**
 * Which panel tabs of one workspace keep a page loaded: the shown ones, plus hidden ones whose
 * manifest asked to keep it. Several panels can be shown at once (one per split group), which the
 * sidebar's single-panel rule cannot express, so only its limit and time-to-live are reused.
 * Pure, so the rule can be read and tested without React.
 */

export type PluginPanelTabVisibility = {
  tabId: string
  shown: boolean
  /** The panel may stay loaded while hidden: it opted in and its plugin is live. */
  retainable: boolean
}

/** Loaded pages by tab id: when each was hidden on a monotonic clock, null while it is shown. */
export type PluginPanelTabPages = ReadonlyMap<string, number | null>

export const NO_PLUGIN_PANEL_TAB_PAGES: PluginPanelTabPages = new Map()

/** True while a tab's page is loaded: before the next pass is stored, a tab hidden in this very
 *  render keeps the page it had while shown. */
export function loadsPluginPanelTabPage(
  pages: PluginPanelTabPages,
  tab: PluginPanelTabVisibility
): boolean {
  return tab.shown || (tab.retainable && pages.has(tab.tabId))
}

/** The pages after what is shown now; returns `pages` itself when nothing changed. */
export function reconcilePluginPanelTabPages(
  pages: PluginPanelTabPages,
  tabs: readonly PluginPanelTabVisibility[],
  now: number,
  limit: number = PLUGIN_PANEL_RETAIN_LIMIT,
  ttlMs: number = PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS
): PluginPanelTabPages {
  const next = new Map<string, number | null>()
  const hidden: { tabId: string; hiddenAt: number }[] = []
  for (const tab of tabs) {
    if (tab.shown) {
      next.set(tab.tabId, null)
      continue
    }
    if (!tab.retainable || !pages.has(tab.tabId)) {
      continue
    }
    const hiddenAt = pages.get(tab.tabId) ?? now
    if (now - hiddenAt < ttlMs) {
      hidden.push({ tabId: tab.tabId, hiddenAt })
    }
  }
  // Over the cap: the pages hidden longest ago are the ones closed.
  hidden.sort((a, b) => b.hiddenAt - a.hiddenAt)
  for (const page of hidden.slice(0, Math.max(0, limit))) {
    next.set(page.tabId, page.hiddenAt)
  }
  const unchanged =
    next.size === pages.size && [...next].every(([tabId, at]) => pages.get(tabId) === at)
  return unchanged ? pages : next
}

/** Closes a hidden page now (its document changed, or it stopped being ready, while hidden). */
export function evictHiddenPluginPanelTabPage(
  pages: PluginPanelTabPages,
  tabId: string
): PluginPanelTabPages {
  if (typeof pages.get(tabId) !== 'number') {
    return pages
  }
  const next = new Map(pages)
  next.delete(tabId)
  return next
}

/** When the next hidden page expires, or null when none is hidden. */
export function nextPluginPanelTabPageExpiry(
  pages: PluginPanelTabPages,
  ttlMs: number = PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS
): number | null {
  let earliest: number | null = null
  for (const hiddenAt of pages.values()) {
    if (hiddenAt !== null && (earliest === null || hiddenAt < earliest)) {
      earliest = hiddenAt
    }
  }
  return earliest === null ? null : earliest + ttlMs
}
