// A bot's Items page shows over its workspace's session, which stays mounted beneath it in the page's
// host stack (or beside it, docked). The session owns what reaches back into it (its chat tabs, the Home
// Chat's draft, a Connect's sign-in) and publishes how to draw the page; the page draws it with its own
// way back.
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { BotPanelOpen } from './MobileBotPanel'

export type BotItemsPageView = {
  open: BotPanelOpen
  /** Leaves the page: Back for a pushed page, closing the column for a docked one. */
  close: () => void
  docked: boolean
  /** In front: a page pushed over it (a file, another workspace) pauses its reads. */
  shown: boolean
}

export type BotItemsPageHost = (view: BotItemsPageView) => ReactNode

const hosts = new Map<string, BotItemsPageHost>()
const listeners = new Map<string, Set<() => void>>()
// Each pushed page's Back, so the session can leave it before showing what it opened.
const pushed = new Map<string, Set<() => void>>()

export function botItemsPageKey(hostId: string, worktreeId: string, executionHost?: string) {
  return JSON.stringify([hostId, executionHost ?? null, worktreeId])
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

/** The session's side: publishes `host` (null while the bot or its items aren't read) each render. */
export function usePublishBotItemsPage(key: string, host: BotItemsPageHost | null) {
  useEffect(() => {
    if (hosts.get(key) !== (host ?? undefined)) {
      if (host) {
        hosts.set(key, host)
      } else {
        hosts.delete(key)
      }
      notify(key)
    }
  })
  useEffect(
    () => () => {
      hosts.delete(key)
      notify(key)
    },
    [key]
  )
}

export function useBotItemsPageHost(key: string): BotItemsPageHost | null {
  const subscribe = useCallback((listener: () => void) => addTo(listeners, key, listener), [key])
  return useSyncExternalStore(subscribe, () => hosts.get(key) ?? null)
}

/** Whether the session has published its page yet; only presence, so its own renders don't wake it. */
export function useBotItemsPagePublished(key: string): boolean {
  const subscribe = useCallback((listener: () => void) => addTo(listeners, key, listener), [key])
  return useSyncExternalStore(subscribe, () => hosts.has(key))
}

// Pushed pages in front, per key: the session's dictation hears an item's comment while one is.
const inFront = new Map<string, number>()

/** A pushed page's side: in front of its session, so the session's mic serves its comment box. */
export function useShowBotItemsPage(key: string, shown: boolean) {
  useEffect(() => {
    if (!shown) {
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
export function useBotItemsPageInFront(key: string): boolean {
  const subscribe = useCallback((listener: () => void) => addTo(listeners, key, listener), [key])
  return useSyncExternalStore(subscribe, () => inFront.has(key))
}

/** A pushed page's side: its Back, while it is mounted. */
export function useBotItemsPageBack(key: string, back: () => void) {
  useEffect(() => addTo(pushed, key, back), [key, back])
}

/** Leaves the pushed Items page, if one shows, before the session shows what it opened. */
export function leaveBotItemsPage(key: string) {
  for (const back of pushed.get(key) ?? []) {
    back()
  }
}

// Where each push opens, by the id its route carries: a settings page is more than a URL should hold.
const opens = new Map<string, BotPanelOpen>()
let lastOpen = 0

/** The route param for a push that opens on `open`. */
export function botItemsPageOpenParam(open: BotPanelOpen): string {
  const id = String((lastOpen += 1))
  opens.set(id, open)
  return id
}

/** What the page's push asked for; the list for anything else. Spent as the page leaves. */
export function useBotItemsPageOpen(id: string | undefined): BotPanelOpen {
  const [open] = useState<BotPanelOpen>(() => (id ? opens.get(id) : undefined) ?? { tab: 'items' })
  useEffect(
    () => () => {
      if (id) {
        opens.delete(id)
      }
    },
    [id]
  )
  return open
}
