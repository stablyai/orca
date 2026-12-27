// A bot's Items page shows over its workspace's session, which stays mounted beneath it in the page's
// host stack (or beside it, docked). The session owns what reaches back into it (its chat tabs, the Home
// Chat's draft, a Connect's sign-in) and publishes how to draw the page; the page draws it with its own
// way back.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import type { BotPanelOpen } from '../panel/MobileBotPanel'
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

/** One-shot session route param value telling a restored/handed-off session to open its Items page. */
export const BOT_ITEMS_OPEN_PANE_KEY = 'bot-items'
/** The same for the bot's settings, which a bot row's long press menu opens. */
export const BOT_SETTINGS_OPEN_PANE_KEY = 'bot-settings'
const BOT_SETTINGS_OVER_CHAT = `${BOT_SETTINGS_OPEN_PANE_KEY}:`

/** Opens the bot's settings over `chatPane`, which Back then returns to. */
export function botSettingsPaneKey(chatPane?: string | null): string {
  return chatPane ? `${BOT_SETTINGS_OVER_CHAT}${chatPane}` : BOT_SETTINGS_OPEN_PANE_KEY
}

/** What a settings pane key opens: the chat beneath, if it names one. Null for any other key. */
export function readBotSettingsPaneKey(
  paneKey: string | null | undefined
): { chatPane: string | null } | null {
  if (paneKey === BOT_SETTINGS_OPEN_PANE_KEY) {
    return { chatPane: null }
  }
  return paneKey?.startsWith(BOT_SETTINGS_OVER_CHAT)
    ? { chatPane: paneKey.slice(BOT_SETTINGS_OVER_CHAT.length) || null }
    : null
}
/** Marks an Items push triggered by cold/handed-off restore so a degraded shell cannot loop redirects. */
export const BOT_ITEMS_RESTORED_PARAM = 'restored'

export type BotItemsPageView = {
  open: BotPanelOpen
  /** Leaves the page: Back for a pushed page, closing the column for a docked one. */
  close: () => void
  docked: boolean
  /** In front: a page pushed over it (a file, another workspace) pauses its reads. */
  shown: boolean
}

export type BotItemsPageHost = (view: BotItemsPageView) => ReactNode

export type BotItemsPageLaunch = {
  open: BotPanelOpen
  slot: string | null
}

const ITEMS_LIST: BotPanelOpen = { tab: 'items' }
const MAX_PENDING_OPENS = 32

const hosts = new Map<string, BotItemsPageHost>()
const listeners = new Map<string, Set<() => void>>()
// Each pushed page's Back, so the session can leave it before showing what it opened.
const pushed = new Map<string, Set<() => void>>()
let lastHostSlot = 0

/** Unique per-session slot id so two sessions on the same workspace never collide. */
export function createBotItemsPageSlot(): string {
  lastHostSlot += 1
  return String(lastHostSlot)
}

export function botItemsPageKey(
  hostId: string,
  worktreeId: string,
  executionHost?: string,
  sessionSlot?: string
) {
  return JSON.stringify([hostId, executionHost ?? null, worktreeId, sessionSlot ?? null])
}

function addTo(map: Map<string, Set<() => void>>, key: string, entry: () => void) {
  const set = map.get(key) ?? new Set()
  map.set(key, set)
  set.add(entry)
  return () => {
    set.delete(entry)
    if (set.size === 0 && map.get(key) === set) {
      map.delete(key)
    }
  }
}

function notify(key: string) {
  listeners.get(key)?.forEach((listener) => listener())
}

/** The session's side: publishes `host` (null while the bot or its items aren't read). */
export function usePublishBotItemsPage(key: string, host: BotItemsPageHost | null) {
  const publishedRef = useRef<BotItemsPageHost | null>(null)
  useEffect(() => {
    if (host) {
      publishedRef.current = host
      if (hosts.get(key) !== host) {
        hosts.set(key, host)
        notify(key)
      }
    } else if (publishedRef.current !== null && hosts.get(key) === publishedRef.current) {
      publishedRef.current = null
      hosts.delete(key)
      notify(key)
    }
  }, [key, host])
  useEffect(
    () => () => {
      if (publishedRef.current !== null && hosts.get(key) === publishedRef.current) {
        publishedRef.current = null
        hosts.delete(key)
        notify(key)
      }
    },
    [key]
  )
}

export function useBotItemsPageHost(key: string | null): BotItemsPageHost | null {
  const subscribe = useCallback(
    (listener: () => void) => (key ? addTo(listeners, key, listener) : subscribeToNothing()),
    [key]
  )
  return useSyncExternalStore(subscribe, () => (key ? (hosts.get(key) ?? null) : null))
}

/** Whether the session has published its page yet; only presence, so its own renders don't wake it. */
export function useBotItemsPagePublished(key: string | null): boolean {
  const subscribe = useCallback(
    (listener: () => void) => (key ? addTo(listeners, key, listener) : subscribeToNothing()),
    [key]
  )
  return useSyncExternalStore(subscribe, () => (key ? hosts.has(key) : false))
}

// Pushed pages in front, per key: the session's dictation hears an item's comment while one is.
const inFront = new Map<string, number>()

export function isBotItemsPageInFront(key: string): boolean {
  return inFront.has(key)
}

/** A pushed page's side: in front of its session, so the session's mic serves its comment box. */
export function useShowBotItemsPage(key: string | null, shown: boolean) {
  useEffect(() => {
    if (!key || !shown) {
      return
    }
    inFront.set(key, (inFront.get(key) ?? 0) + 1)
    notify(key)
    return () => {
      const left = (inFront.get(key) ?? 1) - 1
      if (left > 0) {
        inFront.set(key, left)
      } else {
        inFront.delete(key)
      }
      notify(key)
    }
  }, [key, shown])
}

/** The session's side: whether its pushed Items page is the screen in front. */
export function useBotItemsPageInFront(key: string | null): boolean {
  const subscribe = useCallback(
    (listener: () => void) => (key ? addTo(listeners, key, listener) : subscribeToNothing()),
    [key]
  )
  return useSyncExternalStore(subscribe, () => (key ? inFront.has(key) : false))
}

const ITEM_ONLY_COVER_MS = 8000

/** Uncover once, even if the user later opens the underlying chat. Bound the wait for unavailable pages. */
export function useCoverUntilBotItemsPage(pageKey: string, requested: boolean) {
  const [coverBot, setCoverBot] = useState(requested)
  const itemInFront = useBotItemsPageInFront(coverBot ? pageKey : null)
  if (coverBot && itemInFront) {
    setCoverBot(false)
  }
  useEffect(() => {
    if (!coverBot) {
      return
    }
    const timer = setTimeout(() => setCoverBot(false), ITEM_ONLY_COVER_MS)
    return () => clearTimeout(timer)
  }, [coverBot])
  return coverBot
}

/** A pushed page's side: its Back, while it is mounted. */
export function useBotItemsPageBack(key: string | null, back: () => void) {
  useEffect(() => (key ? addTo(pushed, key, back) : undefined), [key, back])
}

/** Leaves the pushed Items page, if one shows, before the session shows what it opened. */
export function leaveBotItemsPage(key: string) {
  for (const back of pushed.get(key) ?? []) {
    back()
  }
}

// Where each push opens, by the id its route carries: a settings page is more than a URL should hold.
const opens = new Map<string, BotItemsPageLaunch>()
let lastOpen = 0

/** The route param for a push that opens on `open` bound to the pushing session's `slot`. */
export function botItemsPageOpenParam(open: BotPanelOpen, slot?: string): string {
  const id = String((lastOpen += 1))
  opens.set(id, { open, slot: slot ?? null })
  // Bound pending opens in FIFO order so refused pushes cannot leak entries unboundedly.
  while (opens.size > MAX_PENDING_OPENS) {
    const oldest = opens.keys().next().value
    if (oldest === undefined) {
      break
    }
    opens.delete(oldest)
  }
  return id
}

/** What the page's push asked for and which session slot pushed it. Spent as the page leaves. */
export function useBotItemsPageLaunch(id: string | undefined): BotItemsPageLaunch {
  const [launch] = useState<BotItemsPageLaunch>(
    () => (id ? opens.get(id) : undefined) ?? { open: ITEMS_LIST, slot: null }
  )
  useEffect(
    () => () => {
      if (id) {
        opens.delete(id)
      }
    },
    [id]
  )
  return launch
}

/** What the page's push asked for; the list for anything else. Spent as the page leaves. */
export function useBotItemsPageOpen(id: string | undefined): BotPanelOpen {
  return useBotItemsPageLaunch(id).open
}
