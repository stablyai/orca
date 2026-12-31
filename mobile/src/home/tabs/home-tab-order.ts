import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'

/** The inline pages Home itself shows; Tasks and Artifacts open over it. */
export const HOME_TABS = [
  'feed',
  'recent',
  'folders',
  'usage',
  'bots',
  'agents',
  'workspaces',
  'activity',
  'automations'
] as const
export type HomeTabId = (typeof HOME_TABS)[number]

/** Every reorderable / hideable Home destination. */
export const ALL_HOME_BAR_ITEMS = [
  'feed',
  'recent',
  'folders',
  'usage',
  'workspaces',
  'bots',
  'agents',
  'activity',
  'automations',
  'tasks',
  'artifacts'
] as const
export type HomeBarItemId = (typeof ALL_HOME_BAR_ITEMS)[number]

export type HomeTabConfig = {
  readonly order: readonly HomeBarItemId[]
  readonly hidden: readonly HomeBarItemId[]
  readonly barSlots: 3 | 4
}

export const HOME_TAB_ORDER_KEY = 'orca:homeTabOrder:v1'

export const DEFAULT_HOME_TAB_CONFIG: HomeTabConfig = {
  order: ALL_HOME_BAR_ITEMS,
  hidden: [],
  barSlots: 4
}

const INLINE_SET: ReadonlySet<string> = new Set<string>(HOME_TABS)
const ITEM_SET: ReadonlySet<string> = new Set<string>(ALL_HOME_BAR_ITEMS)
const FEED_SUBSUMED_BADGE_IDS: ReadonlySet<HomeBarItemId> = new Set<HomeBarItemId>([
  'bots',
  'agents',
  'activity'
])
const BEFORE_WORKSPACES: readonly HomeBarItemId[] = ALL_HOME_BAR_ITEMS.filter(
  (id) => id !== 'workspaces'
)

export function isHomeBarItemId(value: unknown): value is HomeBarItemId {
  return typeof value === 'string' && ITEM_SET.has(value)
}

export function isInlineHomeTab(id: HomeBarItemId): id is HomeTabId {
  return INLINE_SET.has(id)
}

function normalizeOrder(raw: unknown): HomeBarItemId[] {
  const incoming = Array.isArray(raw) ? raw.filter(isHomeBarItemId) : []
  if (incoming.includes('workspaces')) {
    return [...new Set<HomeBarItemId>([...incoming, ...ALL_HOME_BAR_ITEMS])]
  }
  const older = [...new Set<HomeBarItemId>([...incoming, ...BEFORE_WORKSPACES])]
  if (older.every((id, index) => id === BEFORE_WORKSPACES[index])) {
    return [...ALL_HOME_BAR_ITEMS]
  }
  // Saved order predates Workspaces: keep the owner's bar and place Workspaces first under More.
  return [...older.slice(0, 4), 'workspaces', ...older.slice(4)]
}

function normalizeHidden(raw: unknown, order: readonly HomeBarItemId[]): HomeBarItemId[] {
  const incoming = Array.isArray(raw) ? raw.filter(isHomeBarItemId) : []
  const hidden = [...new Set<HomeBarItemId>(incoming)]
  const hiddenSet = new Set<HomeBarItemId>(hidden)
  const hasVisibleInline = order.some((id) => isInlineHomeTab(id) && !hiddenSet.has(id))
  if (!hasVisibleInline) {
    const healId = order.find(isInlineHomeTab) ?? 'feed'
    return hidden.filter((id) => id !== healId)
  }
  return hidden
}

/**
 * Decodes either the new structured HomeTabConfig object or the legacy string[]
 * orca:homeTabOrder:v1 payload (where Feed was implicitly fixed at index 0).
 */
export function decodeHomeTabConfig(raw: string | null): HomeTabConfig {
  if (!raw) {
    return DEFAULT_HOME_TAB_CONFIG
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const legacy = parsed.filter(isHomeBarItemId).filter((id) => id !== 'feed')
      return {
        order: normalizeOrder(['feed', ...legacy]),
        hidden: [],
        barSlots: 4
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      return DEFAULT_HOME_TAB_CONFIG
    }
    const record = parsed as Record<string, unknown>
    const order = normalizeOrder(record.order)
    const hidden = normalizeHidden(record.hidden, order)
    const barSlots: 3 | 4 = record.barSlots === 3 ? 3 : 4
    return { order, hidden, barSlots }
  } catch {
    return DEFAULT_HOME_TAB_CONFIG
  }
}

export function firstVisibleInlineTab(config: HomeTabConfig): HomeTabId {
  const hiddenSet = new Set<HomeBarItemId>(config.hidden)
  for (const id of config.order) {
    if (isInlineHomeTab(id) && !hiddenSet.has(id)) {
      return id
    }
  }
  return 'feed'
}

export function visibleHomeBarItems(
  config: HomeTabConfig,
  options: { showArtifacts: boolean }
): HomeBarItemId[] {
  const hiddenSet = new Set<HomeBarItemId>(config.hidden)
  return config.order.filter((id) => {
    if (hiddenSet.has(id)) {
      return false
    }
    if (id === 'artifacts' && !options.showArtifacts) {
      return false
    }
    return true
  })
}

export function splitTabBarAndMore(
  config: HomeTabConfig,
  options: { showArtifacts: boolean }
): {
  barItems: HomeBarItemId[]
  moreItems: HomeBarItemId[]
  hiddenItems: HomeBarItemId[]
} {
  const visible = visibleHomeBarItems(config, options)
  const hiddenSet = new Set<HomeBarItemId>(config.hidden)
  const hiddenItems = config.order.filter(
    (id) => hiddenSet.has(id) && (id !== 'artifacts' || options.showArtifacts)
  )
  return {
    barItems: visible.slice(0, config.barSlots),
    moreItems: visible.slice(config.barSlots),
    hiddenItems
  }
}

/**
 * Sum badges for items inside More without double-counting asks already covered by `feed`.
 */
export function computeMoreTabBadge(
  barItems: readonly HomeBarItemId[],
  moreItems: readonly HomeBarItemId[],
  badges: Partial<Record<HomeBarItemId, number>>
): number {
  const feedCovered = barItems.includes('feed') || moreItems.includes('feed')
  return moreItems.reduce((sum, id) => {
    if (feedCovered && FEED_SUBSUMED_BADGE_IDS.has(id)) {
      return sum
    }
    return sum + (badges[id] ?? 0)
  }, 0)
}

/**
 * Consolidates attention badges onto Feed (Needs you + Unread) and suppresses duplicate
 * badges on bots/agents/activity while Feed is visible. Recent, Folders, and Workspaces stay badge-free.
 */
export function resolveHomeTabBadges(params: {
  config: HomeTabConfig
  feedBadge: number
  botsBadge: number
  agentsBadge: number
  activityBadge: number
}): Partial<Record<HomeBarItemId, number>> {
  const { config, feedBadge, botsBadge, agentsBadge, activityBadge } = params
  const feedHidden = config.hidden.includes('feed')
  return {
    feed: feedHidden ? 0 : feedBadge,
    recent: 0,
    folders: 0,
    workspaces: 0,
    bots: feedHidden ? botsBadge : 0,
    agents: feedHidden ? agentsBadge : 0,
    activity: feedHidden ? activityBadge : 0
  }
}

export type ToggleTabVisibilityResult =
  | { config: HomeTabConfig; blocked: null }
  | { config: HomeTabConfig; blocked: 'last_visible_inline_tab' }

export function toggleHomeTabHidden(
  config: HomeTabConfig,
  id: HomeBarItemId
): ToggleTabVisibilityResult {
  const hiddenSet = new Set<HomeBarItemId>(config.hidden)
  if (hiddenSet.has(id)) {
    hiddenSet.delete(id)
    return {
      config: { ...config, hidden: config.order.filter((item) => hiddenSet.has(item)) },
      blocked: null
    }
  }
  if (isInlineHomeTab(id)) {
    const remainingVisibleInline = config.order.filter(
      (item) => item !== id && isInlineHomeTab(item) && !hiddenSet.has(item)
    )
    if (remainingVisibleInline.length === 0) {
      return { config, blocked: 'last_visible_inline_tab' }
    }
  }
  hiddenSet.add(id)
  return {
    config: { ...config, hidden: config.order.filter((item) => hiddenSet.has(item)) },
    blocked: null
  }
}

/** Applies a drag reorder of the currently listed ids; unlisted ids keep their relative slots. */
export function reorderHomeTabs(
  config: HomeTabConfig,
  listedOrder: readonly HomeBarItemId[]
): HomeTabConfig {
  const listedSet = new Set<HomeBarItemId>(listedOrder)
  let cursor = 0
  const nextOrder = config.order.map((id) =>
    listedSet.has(id) ? (listedOrder[cursor++] ?? id) : id
  )
  return { ...config, order: nextOrder }
}

export function isDefaultHomeTabConfig(config: HomeTabConfig): boolean {
  return (
    config.barSlots === DEFAULT_HOME_TAB_CONFIG.barSlots &&
    config.hidden.length === 0 &&
    config.order.every((id, idx) => id === DEFAULT_HOME_TAB_CONFIG.order[idx])
  )
}

let current: HomeTabConfig = DEFAULT_HOME_TAB_CONFIG
let saved: HomeTabConfig = current
let revision = 0
let hydrated = false
let resolveHydrated: (() => void) | null = null
const hydratedPromise = new Promise<void>((resolve) => {
  resolveHydrated = resolve
})
let writeChain: Promise<void> = Promise.resolve()
const listeners = createListenerSet()

function markHydrated(): void {
  if (!hydrated) {
    hydrated = true
    resolveHydrated?.()
    resolveHydrated = null
  }
}

function publish(next: HomeTabConfig): void {
  current = next
  listeners.notify()
}

/** Takes the boot batch's read, so the bar's first frame already has the saved layout. */
export function seedHomeTabOrder(read: Promise<string | null>): void {
  void read.then(
    (raw) => {
      if (revision === 0 && raw !== null) {
        saved = decodeHomeTabConfig(raw)
        publish(saved)
      }
      markHydrated()
    },
    () => {
      markHydrated()
    }
  )
}

export function isHomeTabConfigHydrated(): boolean {
  return hydrated
}

export function whenHomeTabConfigHydrated(timeoutMs = 1000): Promise<void> {
  if (hydrated) {
    return Promise.resolve()
  }
  return Promise.race([
    hydratedPromise,
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
  ])
}

export function readHomeTabConfig(): HomeTabConfig {
  return current
}

export function setHomeTabConfig(next: HomeTabConfig, onFailure?: () => void): void {
  const change = ++revision
  markHydrated()
  publish(next)
  writeChain = writeChain.then(async () => {
    try {
      await AsyncStorage.setItem(HOME_TAB_ORDER_KEY, JSON.stringify(next))
      saved = next
    } catch {
      if (change === revision) {
        publish(saved)
        onFailure?.()
      }
    }
  })
}

export function resetHomeTabConfig(onFailure?: () => void): void {
  setHomeTabConfig(DEFAULT_HOME_TAB_CONFIG, onFailure)
}

export function useHomeTabConfig(): HomeTabConfig {
  return useSyncExternalStore(listeners.subscribe, readHomeTabConfig, readHomeTabConfig)
}
