import { isPluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'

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

export type PluginPanelHostSlot = 'primary' | 'secondary'

export type RetainedPluginPanelInSlot = RetainedPluginPanel & {
  slot: PluginPanelHostSlot
}

/**
 * Mount order, never recency order: React moves a keyed node to reorder it, and Electron destroys
 * a `<webview>` guest whose element leaves the document, so entries only append or drop out.
 */
export type PluginPanelRetention = readonly RetainedPluginPanel[]
export type SplitPluginPanelRetention = readonly RetainedPluginPanelInSlot[]

export const NO_RETAINED_PLUGIN_PANELS: PluginPanelRetention = []
export const NO_SPLIT_RETAINED_PLUGIN_PANELS: SplitPluginPanelRetention = []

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

export type SplitPluginPanelRetentionInput = {
  primaryShown: string | null
  secondaryShown: string | null
  retainable: (tabKey: string) => boolean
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

function sameSplitRetention(a: SplitPluginPanelRetention, b: SplitPluginPanelRetention): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => {
      const other = b[index]
      return (
        other?.tabKey === entry.tabKey &&
        other.hiddenAt === entry.hiddenAt &&
        other.slot === entry.slot
      )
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

/**
 * Reconciles retention across both split hosts under one window-wide hidden-panel budget and
 * deduplicates panels moved between slots so one plugin binding never mounts twice.
 */
export function reconcileSplitPluginPanelRetention(
  state: SplitPluginPanelRetention,
  input: SplitPluginPanelRetentionInput
): SplitPluginPanelRetention {
  const limit = input.limit ?? PLUGIN_PANEL_RETAIN_LIMIT
  const ttlMs = input.ttlMs ?? PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS
  const primaryShown = input.primaryShown
  const secondaryShown =
    input.secondaryShown !== null && input.secondaryShown !== primaryShown
      ? input.secondaryShown
      : null
  const next: RetainedPluginPanelInSlot[] = []
  for (const entry of state) {
    const shownInSlot = entry.slot === 'primary' ? primaryShown : secondaryShown
    if (entry.tabKey === shownInSlot) {
      next.push(entry.hiddenAt === null ? entry : { ...entry, hiddenAt: null })
      continue
    }
    if (entry.tabKey === primaryShown || entry.tabKey === secondaryShown) {
      continue
    }
    const hiddenAt = entry.hiddenAt ?? input.now
    if (limit > 0 && input.retainable(entry.tabKey) && input.now - hiddenAt < ttlMs) {
      next.push(entry.hiddenAt === hiddenAt ? entry : { ...entry, hiddenAt })
    }
  }
  const shownBySlot: readonly (readonly [PluginPanelHostSlot, string | null])[] = [
    ['primary', primaryShown],
    ['secondary', secondaryShown]
  ]
  for (const [slot, shown] of shownBySlot) {
    if (shown !== null && !next.some((entry) => entry.slot === slot && entry.tabKey === shown)) {
      next.push({ tabKey: shown, hiddenAt: null, slot })
    }
  }
  // Over the shared cap: evict oldest hidden first; on simultaneous hide (e.g. sidebar close), keep primary.
  const hidden = next
    .filter((entry) => entry.hiddenAt !== null)
    .sort(
      (a, b) =>
        (a.hiddenAt ?? 0) - (b.hiddenAt ?? 0) ||
        (a.slot === b.slot ? 0 : a.slot === 'secondary' ? -1 : 1)
    )
  const evicted = new Set(hidden.slice(0, Math.max(0, hidden.length - limit)))
  const kept = evicted.size > 0 ? next.filter((entry) => !evicted.has(entry)) : next
  return sameSplitRetention(kept, state) ? state : kept
}

/** Closes a hidden panel now (not ready, or its document or guest changed while hidden). */
export function evictHiddenPluginPanel<T extends RetainedPluginPanel>(
  state: readonly T[],
  tabKey: string
): readonly T[] {
  const index = state.findIndex((entry) => entry.tabKey === tabKey && entry.hiddenAt !== null)
  return index === -1 ? state : state.filter((_, entryIndex) => entryIndex !== index)
}

/** When the next hidden panel expires, or null when none is hidden. */
export function nextPluginPanelRetentionExpiry(
  state: readonly RetainedPluginPanel[],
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
