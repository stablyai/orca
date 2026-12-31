import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import { useFocusEffect, usePathname, type Href } from 'expo-router'
import { createListenerSet } from '#shared/collections/listener-set'
import { holdSessionLeave } from '../session/session-leave-guard'
import { usePageBridgeClient } from '../transport/connection/client-context.web'

/** The computer's screen beside Home's list: a workspace or room, and its tab in view once that is known. */
export type Beside = {
  hostId: string
  targetId: string
  paneKey?: string
  /** Opened by Home itself, and not touched yet. */
  unasked?: boolean
}

/** True for the screens beside Home, which lead to one another in place. */
export const BesideHomeContext = createContext(false)

let opener: ((href: Href) => void) | null = null
let shown: Beside | null = null
let lastOpened: string | null = null
const listeners = createListenerSet()

/** Set while Home stands beside the screens it opens; they then open there rather than over it. */
export function setOpensBeside(next: ((href: Href) => void) | null): void {
  opener = next
  listeners.notify()
}

/** Whether what Home opens stands beside it. */
export const useOpensBeside = (): boolean =>
  useSyncExternalStore(listeners.subscribe, () => opener !== null)

let unasked = false

/** Opens what `open` opens without anyone asking for it, so nothing in it counts as read until it is touched. */
export function openUnasked(open: () => void): void {
  unasked = true
  open()
  unasked = false
}

/** Someone reads or uses what Home opened by itself. */
export function touchBeside(): void {
  if (shown?.unasked) {
    showBeside({ ...shown, unasked: false })
  }
}

/** Whether Home opened this by itself and it is still untouched. */
export function useIsUnasked(): boolean {
  const beside = useContext(BesideHomeContext)
  return useSyncExternalStore(listeners.subscribe, () => beside && shown?.unasked === true)
}

const SCREEN_HREF = /^\/h\/([^/?#]+)(?:\/([^/?#]+)(?:\/([^/?#]+))?)?/
// Drawn by the app, or over what is already open.
const OVER_HOME = new Set(['edit', 'new-workspace', 'shared'])

/** Whether this screen can stand beside Home. */
export function standsBeside(href: string): boolean {
  const [, host, screen = ''] = SCREEN_HREF.exec(href) ?? []
  return host !== undefined && !OVER_HOME.has(screen)
}

/** Opens a computer's screen beside Home, in the place of the one there; false when the app should open it. */
export function openBeside(href: string): boolean {
  const [, host = '', , target = ''] = SCREEN_HREF.exec(href) ?? []
  if (opener === null || !standsBeside(href)) {
    return false
  }
  // An unsaved note asks first, and keeps its screen until it is answered.
  if (!holdSessionLeave()) {
    showBeside({
      hostId: decodeURIComponent(host),
      targetId: decodeURIComponent(target),
      paneKey: new URLSearchParams(href.split('?')[1] ?? '').get('paneKey') ?? undefined,
      unasked
    })
    lastOpened = href
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matched as a computer's screen above.
    opener(href as Href)
  }
  return true
}

/** What stands beside Home now, so its row can say so. */
export function showBeside(next: Beside | null): void {
  shown = next
  listeners.notify()
}

export const shownBeside = (): Beside | null => shown

export const useShownBeside = (): Beside | null =>
  useSyncExternalStore(listeners.subscribe, shownBeside)

/** The href of the screen at `pathname`; one that just opened isn't in the page's address yet. */
export function hrefBeside(pathname: string): string | null {
  const at = window.location
  return decodedPath(at.pathname) === decodedPath(pathname)
    ? `${at.pathname}${at.search}`
    : lastOpened
}

/** A path as its ids read; one with a stray % reads as it is. */
export function decodedPath(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

/** Whether a computer's screen is open beside Home; Back then steps through that side first. */
export const useHasBeside = (): boolean => usePathname().startsWith('/h/')

/** Keeps Home's lit row on the tab in view. */
export function useShowBeside(hostId: string, targetId: string, paneKey: string | undefined): void {
  const beside = useContext(BesideHomeContext)
  useFocusEffect(
    useCallback(() => {
      if (beside) {
        const same = shown?.hostId === hostId && shown.targetId === targetId
        showBeside({ hostId, targetId, paneKey, unasked: same && shown?.unasked })
      }
    }, [beside, hostId, targetId, paneKey])
  )
}

/** Opens what is beside Home in its computer's own page, over Home; null when this is that page. */
export function useOpenOverHome(): (() => void) | null {
  const beside = useContext(BesideHomeContext)
  const client = usePageBridgeClient()
  const pathname = usePathname()
  const open = useCallback(() => {
    const href = hrefBeside(pathname)
    if (href) {
      client.notifyNavigate(href)
    }
  }, [client, pathname])
  return beside ? open : null
}

/** Nothing stands beside the list, so its rows may mark the computer's own active workspace. */
export const useNothingBeside = (): boolean => useShownBeside() === null

/** Whether this row's screen is the one beside the list. */
export function useIsBeside(
  hostId: string | undefined,
  targetId: string,
  paneKey?: string
): boolean {
  return useSyncExternalStore(
    listeners.subscribe,
    () =>
      shown !== null &&
      shown.hostId === hostId &&
      shown.targetId === targetId &&
      (paneKey === undefined || shown.paneKey === paneKey)
  )
}
