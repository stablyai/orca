import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import { useFocusEffect, usePathname, type Href } from 'expo-router'
import { createListenerSet } from '#shared/collections/listener-set'
import { holdSessionLeave } from '../session/session-leave-guard'
import { usePageBridgeClient } from '../transport/connection/client-context.web'

/** The computer's screen beside Home's list: a workspace or room, and its tab in view once that is known. */
type Beside = { hostId: string; targetId: string; paneKey?: string }

/** True for the screens beside Home, which lead to one another in place. */
export const BesideHomeContext = createContext(false)

let opener: ((href: Href) => void) | null = null
let shown: Beside | null = null
let lastOpened: string | null = null
const listeners = createListenerSet()

/** Set while Home stands beside the screens it opens; they then open there rather than over it. */
export function setOpensBeside(next: ((href: Href) => void) | null): void {
  opener = next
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
      paneKey: new URLSearchParams(href.split('?')[1] ?? '').get('paneKey') ?? undefined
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
        showBeside({ hostId, targetId, paneKey })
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

/** A workspace row is lit for the one beside the list, or with nothing there for the computer's active one. */
export function useIsRowLit(
  hostId: string | undefined,
  targetId: string,
  active: boolean
): boolean {
  const beside = useIsBeside(hostId, targetId)
  return useSyncExternalStore(listeners.subscribe, () => shown === null) ? active : beside
}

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
