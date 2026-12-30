// Live deck of agent-driven pages for the floating preview; owns the IPC subscription and the deck's timers.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import {
  browserGuestActivity,
  onBrowserGuestActivity
} from '@/lib/browser/guest/browser-guest-activity'
import {
  EMPTY_PREVIEW_DECK,
  PREVIEW_BUSY_MS,
  applyPreviewActivity,
  bringPreviewCardToFront,
  cyclePreviewDeck,
  dismissPreviewCard,
  forgetPreviewPage,
  nextPreviewReapAt,
  reapPreviewDeck,
  togglePreviewDeckCollapsed,
  togglePreviewDeckPinned,
  type PreviewCard,
  type PreviewDeck
} from './browser-agent-preview-deck'
import { pruneBrowserAgentPreviewFrames } from './use-browser-agent-preview-frame'

/** Short grace window so an agent's first event on a brand-new tab waits for the store record. */
export const PENDING_ACTIVE_TTL_MS = 3_000
export const MAX_PENDING_ACTIVE = 16

export type BrowserAgentPreviewSnapshot = {
  deck: PreviewDeck
  /** Cards for pages the person is not already looking at; last is the front card. */
  shown: readonly PreviewCard[]
  /** Clock of the last commit, so busy state renders without reading time during render. */
  now: number
}

let deck: PreviewDeck = EMPTY_PREVIEW_DECK
let snapshot: BrowserAgentPreviewSnapshot = { deck, shown: [], now: 0 }
let reapTimer: ReturnType<typeof setTimeout> | null = null
let busyTimer: ReturnType<typeof setTimeout> | null = null
let pendingTimer: ReturnType<typeof setTimeout> | null = null
let unsubscribePendingPages: (() => void) | null = null
let lastObservedPagesRef:
  | ReturnType<typeof useAppStore.getState>['browserPagesByWorkspace']
  | null = null
const pendingActive = new Map<string, number>()
let consumers = 0
let stopSources: (() => void) | null = null
const listeners = new Set<() => void>()

function isPreviewPageShown(pageId: string): boolean {
  return browserGuestActivity.get(pageId)?.visible !== true
}

function shownCardsFor(source: PreviewDeck): PreviewCard[] {
  return source.cards.filter((c) => isPreviewPageShown(c.pageId))
}

function sameCardOrder(a: readonly PreviewCard[], b: readonly PreviewCard[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

function publish(now: number): void {
  snapshot = { deck, shown: shownCardsFor(deck), now }
  for (const listener of listeners) {
    listener()
  }
}

function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
  if (timer) {
    clearTimeout(timer)
  }
  return null
}

function stopPendingWatcher(): void {
  pendingTimer = clearTimer(pendingTimer)
  unsubscribePendingPages?.()
  unsubscribePendingPages = null
  lastObservedPagesRef = null
}

function schedulePendingExpiry(now: number): void {
  pendingTimer = clearTimer(pendingTimer)
  if (pendingActive.size === 0) {
    stopPendingWatcher()
    return
  }
  let earliest = Number.POSITIVE_INFINITY
  for (const expiresAt of pendingActive.values()) {
    if (expiresAt < earliest) {
      earliest = expiresAt
    }
  }
  pendingTimer = setTimeout(
    () => {
      const at = Date.now()
      for (const [pageId, expiresAt] of pendingActive) {
        if (expiresAt <= at) {
          pendingActive.delete(pageId)
        }
      }
      schedulePendingExpiry(at)
    },
    Math.max(0, earliest - now) + 16
  )
}

function reconcilePendingPages(
  pages: ReturnType<typeof useAppStore.getState>['browserPagesByWorkspace'],
  now: number
): void {
  if (pendingActive.size === 0) {
    stopPendingWatcher()
    return
  }
  let next = deck
  for (const [pageId, expiresAt] of pendingActive) {
    if (expiresAt <= now) {
      pendingActive.delete(pageId)
      continue
    }
    if (findPage(pages, pageId)) {
      pendingActive.delete(pageId)
      next = applyPreviewActivity(next, pageId, true, now, isPreviewPageShown)
    }
  }
  if (pendingActive.size === 0) {
    stopPendingWatcher()
  } else {
    schedulePendingExpiry(now)
  }
  if (next !== deck) {
    commit(next, now)
  }
}

function enqueuePendingActive(pageId: string, now: number): void {
  pendingActive.delete(pageId)
  pendingActive.set(pageId, now + PENDING_ACTIVE_TTL_MS)
  if (pendingActive.size > MAX_PENDING_ACTIVE) {
    const oldest = pendingActive.keys().next().value
    if (oldest !== undefined) {
      pendingActive.delete(oldest)
    }
  }
  if (!unsubscribePendingPages) {
    lastObservedPagesRef = useAppStore.getState().browserPagesByWorkspace
    unsubscribePendingPages = subscribeAppStoreKeys(['browserPagesByWorkspace'], () => {
      const pages = useAppStore.getState().browserPagesByWorkspace
      if (pages === lastObservedPagesRef) {
        return
      }
      lastObservedPagesRef = pages
      reconcilePendingPages(pages, Date.now())
    })
  }
  schedulePendingExpiry(now)
}

function removePendingActive(pageId: string, now: number): void {
  if (!pendingActive.delete(pageId)) {
    return
  }
  if (pendingActive.size === 0) {
    stopPendingWatcher()
  } else {
    schedulePendingExpiry(now)
  }
}

function scheduleTimers(now: number): void {
  reapTimer = clearTimer(reapTimer)
  busyTimer = clearTimer(busyTimer)
  const reapAt = nextPreviewReapAt(deck)
  if (reapAt !== null) {
    reapTimer = setTimeout(
      () => commit(reapPreviewDeck(deck, Date.now())),
      Math.max(0, reapAt - now) + 16
    )
  }
  let busyUntil: number | null = null
  for (const card of deck.cards) {
    const until = card.lastActivityAt + PREVIEW_BUSY_MS
    if (card.active && until > now) {
      busyUntil = busyUntil === null ? until : Math.min(busyUntil, until)
    }
  }
  if (busyUntil !== null) {
    // Republish as each busy card settles so its own activity marks fade on time.
    busyTimer = setTimeout(
      () => {
        const at = Date.now()
        publish(at)
        scheduleTimers(at)
      },
      Math.max(0, busyUntil - now) + 16
    )
  }
}

function commit(next: PreviewDeck, now = Date.now()): void {
  const changed = next !== deck
  if (next.cards !== deck.cards) {
    pruneBrowserAgentPreviewFrames(next.cards)
  }
  deck = next
  scheduleTimers(now)
  if (changed) {
    publish(now)
  }
}

function startSources(): () => void {
  const unsubscribeActivity = window.api?.browser.onAgentActivity?.(({ browserPageId, active }) => {
    const now = Date.now()
    if (!active) {
      removePendingActive(browserPageId, now)
      commit(applyPreviewActivity(deck, browserPageId, false, now, isPreviewPageShown), now)
      return
    }
    const pages = useAppStore.getState().browserPagesByWorkspace
    if (!findPage(pages, browserPageId)) {
      // New tabs opened by the CLI can report activity before the renderer commits their page record.
      enqueuePendingActive(browserPageId, now)
      return
    }
    removePendingActive(browserPageId, now)
    commit(applyPreviewActivity(deck, browserPageId, true, now, isPreviewPageShown), now)
  })
  // A page the person brings on screen hides its card; leaving it shows the card again.
  const unsubscribeVisibility = onBrowserGuestActivity((pageId) => {
    const now = Date.now()
    if (
      !browserGuestActivity.has(pageId) &&
      !findPage(useAppStore.getState().browserPagesByWorkspace, pageId)
    ) {
      removePendingActive(pageId, now)
      commit(forgetPreviewPage(deck, pageId), now)
      return
    }
    if (!deck.cards.some((c) => c.pageId === pageId)) {
      return
    }
    const nextShown = shownCardsFor(deck)
    if (!sameCardOrder(snapshot.shown, nextShown)) {
      publish(now)
    }
  })
  return () => {
    unsubscribeActivity?.()
    unsubscribeVisibility()
    pendingActive.clear()
    stopPendingWatcher()
    reapTimer = clearTimer(reapTimer)
    busyTimer = clearTimer(busyTimer)
    deck = EMPTY_PREVIEW_DECK
    pruneBrowserAgentPreviewFrames(deck.cards)
    snapshot = { deck, shown: [], now: 0 }
  }
}

/** Ref-counted so a remounted host never doubles the IPC subscription. */
export function startBrowserAgentPreview(): () => void {
  consumers += 1
  if (consumers === 1) {
    stopSources = startSources()
  }
  let stopped = false
  return () => {
    if (stopped) {
      return
    }
    stopped = true
    consumers -= 1
    if (consumers === 0) {
      stopSources?.()
      stopSources = null
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function readSnapshot(): BrowserAgentPreviewSnapshot {
  return snapshot
}

export function hasBrowserAgentPreviewCard(pageId: string): boolean {
  return deck.cards.some((card) => card.pageId === pageId)
}

export function getBrowserAgentPreviewSnapshot(): BrowserAgentPreviewSnapshot {
  return snapshot
}

export function useBrowserAgentPreview(): BrowserAgentPreviewSnapshot {
  return useSyncExternalStore(subscribe, readSnapshot, readSnapshot)
}

function readHasShownCards(): boolean {
  return snapshot.shown.length > 0
}

/** Lets the always-mounted host stay idle until a card needs drawing. */
export function useBrowserAgentPreviewHasCards(): boolean {
  return useSyncExternalStore(subscribe, readHasShownCards, readHasShownCards)
}

export const browserAgentPreviewActions = {
  bringToFront: (pageId: string): void => commit(bringPreviewCardToFront(deck, pageId, Date.now())),
  cycle: (): void => commit(cyclePreviewDeck(deck, Date.now(), isPreviewPageShown)),
  dismiss: (pageId: string): void => commit(dismissPreviewCard(deck, pageId)),
  forget: (pageId: string): void => {
    removePendingActive(pageId, Date.now())
    commit(forgetPreviewPage(deck, pageId))
  },
  togglePinned: (): void => commit(togglePreviewDeckPinned(deck, Date.now())),
  toggleCollapsed: (): void => commit(togglePreviewDeckCollapsed(deck))
}
