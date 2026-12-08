import { isPluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import type { PluginPanelEvictionReason } from '../../../../../shared/plugins/frames/plugin-panel-eviction'

/**
 * Which plugin panels stay mounted in a window: the shown one, plus a few hidden ones whose
 * manifest asked to keep their page. Pure, so the eviction rules are tested without React.
 */

/** Hidden panels kept per window, least recently hidden evicted first. 0 restores close-on-hide. */
export const PLUGIN_PANEL_RETAIN_LIMIT = 1
/** A panel hidden this long is closed; its page loads again when next shown. */
export const PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS = 30 * 60_000

export type RetainedPluginPanel = {
  tabKey: string
  /** When it was last hidden, on the caller's monotonic clock; null while it is shown. */
  hiddenAt: number | null
}

/**
 * Mount order, never recency order: React moves a keyed node to reorder it, and Electron destroys
 * a `<webview>` guest whose element leaves the document, so entries only append or drop out.
 */
export type PluginPanelRetention = readonly RetainedPluginPanel[]

export const NO_RETAINED_PLUGIN_PANELS: PluginPanelRetention = []

/** The plugin panel tab to show, or null when the sidebar shows no panel or another tab. */
export function shownPluginPanelTab(sidebarShowsPanels: boolean, tab: string): string | null {
  return sidebarShowsPanels && isPluginPanelTabKey(tab) ? tab : null
}

export type PluginPanelRetentionInput = {
  /** The panel to show, or null when none is (sidebar closed, another tab, workspace creating). */
  shown: string | null
  /** True for a panel that may stay mounted while hidden: opted in, and its plugin is live. */
  retainable: (tabKey: string) => boolean
  /** Monotonic milliseconds (not wall-clock time, which can step back). */
  now: number
  limit?: number
  ttlMs?: number
}

function sameRetention(a: PluginPanelRetention, b: PluginPanelRetention): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => {
      const other = b[index]
      return other?.tabKey === entry.tabKey && other.hiddenAt === entry.hiddenAt
    })
  )
}

/** The next retention for what is shown now; returns `state` itself when nothing changed. */
export function reconcilePluginPanelRetention(
  state: PluginPanelRetention,
  input: PluginPanelRetentionInput
): PluginPanelRetention {
  const limit = input.limit ?? PLUGIN_PANEL_RETAIN_LIMIT
  const ttlMs = input.ttlMs ?? PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS
  const next: RetainedPluginPanel[] = []
  for (const entry of state) {
    if (entry.tabKey === input.shown) {
      next.push(entry.hiddenAt === null ? entry : { tabKey: entry.tabKey, hiddenAt: null })
      continue
    }
    const hiddenAt = entry.hiddenAt ?? input.now
    if (limit > 0 && input.retainable(entry.tabKey) && input.now - hiddenAt < ttlMs) {
      next.push(entry.hiddenAt === hiddenAt ? entry : { tabKey: entry.tabKey, hiddenAt })
    }
  }
  if (input.shown !== null && !next.some((entry) => entry.tabKey === input.shown)) {
    next.push({ tabKey: input.shown, hiddenAt: null })
  }
  // Over the cap: drop the panels hidden longest ago until it fits.
  const hidden = next
    .filter((entry) => entry.hiddenAt !== null)
    .sort((a, b) => (a.hiddenAt ?? 0) - (b.hiddenAt ?? 0))
  const evicted = new Set(hidden.slice(0, Math.max(0, hidden.length - limit)))
  const kept = evicted.size > 0 ? next.filter((entry) => !evicted.has(entry)) : next
  return sameRetention(kept, state) ? state : kept
}

/** Closes a hidden panel now (not ready, or its document or guest changed while hidden). */
export function evictHiddenPluginPanel(
  state: PluginPanelRetention,
  tabKey: string
): PluginPanelRetention {
  const index = state.findIndex((entry) => entry.tabKey === tabKey && entry.hiddenAt !== null)
  return index === -1 ? state : state.filter((_, entryIndex) => entryIndex !== index)
}

export type PluginPanelEviction = { tabKey: string; reason: PluginPanelEvictionReason }

/**
 * The kept panels `next` closed that `previous` held, and why. `reasons` names the ones a panel
 * closed itself (crashed, stopped answering, changed). A panel that did not opt in closing as it
 * hides is not an eviction.
 */
export function evictedPluginPanels(
  previous: PluginPanelRetention,
  next: PluginPanelRetention,
  input: {
    retainable: (tabKey: string) => boolean
    now: number
    ttlMs?: number
    reasons?: ReadonlyMap<string, PluginPanelEvictionReason>
  }
): PluginPanelEviction[] {
  const ttlMs = input.ttlMs ?? PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS
  const remaining = new Set(next.map((entry) => entry.tabKey))
  const evicted: PluginPanelEviction[] = []
  for (const entry of previous) {
    if (remaining.has(entry.tabKey)) {
      continue
    }
    const known = input.reasons?.get(entry.tabKey)
    if (known) {
      evicted.push({ tabKey: entry.tabKey, reason: known })
    } else if (!input.retainable(entry.tabKey)) {
      // Kept while hidden, then its plugin went away or stopped opting in.
      if (entry.hiddenAt !== null) {
        evicted.push({ tabKey: entry.tabKey, reason: 'changed' })
      }
    } else {
      const expired = entry.hiddenAt !== null && input.now - entry.hiddenAt >= ttlMs
      evicted.push({ tabKey: entry.tabKey, reason: expired ? 'timeout' : 'limit' })
    }
  }
  return evicted
}

/** When the next hidden panel expires, or null when none is hidden. */
export function nextPluginPanelRetentionExpiry(
  state: PluginPanelRetention,
  ttlMs: number = PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS
): number | null {
  let earliest: number | null = null
  for (const entry of state) {
    if (entry.hiddenAt !== null && (earliest === null || entry.hiddenAt < earliest)) {
      earliest = entry.hiddenAt
    }
  }
  return earliest === null ? null : earliest + ttlMs
}
