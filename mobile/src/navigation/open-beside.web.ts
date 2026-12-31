import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import {
  useFocusEffect,
  useGlobalSearchParams,
  usePathname,
  useSegments,
  type Href
} from 'expo-router'
import { createListenerSet } from '#shared/collections/listener-set'
import { holdSessionLeave } from '../session/session-leave-guard'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { stringifyRouteHref, type RouterHref } from './route-href'

/** The computer's screen beside Home's list: a workspace or room, and its tab in view once that is known. */
export type Beside = {
  hostId: string
  targetId: string
  paneKey?: string
  /** Opened by Home itself, and not touched yet. */
  unasked?: boolean
}

/** For the screens beside a list, which lead to one another in place: the list's own path. */
export const BesideListContext = createContext<string | null>(null)

/** Whether this screen stands beside Home. */
export const useIsBesideHome = (): boolean => useContext(BesideListContext) === '/'

let opener: { open: (href: Href) => void; opens: (href: string) => boolean } | null = null
let shown: Beside | null = null
const listeners = createListenerSet()

/** Set while a list stands beside the screens it opens; they then open there rather than over it. */
export function setOpensBeside(
  open: ((href: Href) => void) | null,
  opens: (href: string) => boolean = standsBeside
): void {
  opener = open && { open, opens }
  listeners.notify()
}

let stepping = false

/** Set while the side strip steps through Feed's asks. */
export function setStepping(next: boolean): void {
  stepping = next
  listeners.notify()
}

/** Whether Feed's steps share the side strip with this screen's own buttons. */
export function useIsStepping(): boolean {
  const beside = useIsBesideHome()
  return useSyncExternalStore(listeners.subscribe, () => beside && stepping)
}

/** The same, for an event. */
export const opensBesideNow = (): boolean => opener !== null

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

export const isOpeningUnasked = (): boolean => unasked

/** Someone reads or uses what Home opened by itself. */
export function touchBeside(): void {
  if (shown?.unasked) {
    showBeside({ ...shown, unasked: false })
  }
}

/** Whether Home opened this by itself and it is still untouched. */
export function useIsUnasked(): boolean {
  const beside = useIsBesideHome()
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
  if (opener === null || !opener.opens(href)) {
    return false
  }
  // A running dictation asks first. A note's draft is kept and offered again, as beside the iPad's sidebar.
  if (!holdSessionLeave()) {
    showBeside(
      host === ''
        ? null
        : {
            hostId: decodeURIComponent(host),
            targetId: decodeURIComponent(target),
            paneKey: new URLSearchParams(href.split('?')[1] ?? '').get('paneKey') ?? undefined,
            unasked
          }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list said it opens this one.
    opener.open(href as Href)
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

/** The href of the screen beside Home, from the router: a screen that just opened isn't in the page's address yet. */
export function useHrefBeside(): string {
  const segments: string[] = useSegments()
  const params = useGlobalSearchParams()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open route's own segments and params.
  return stringifyRouteHref({ pathname: `/${segments.join('/')}`, params } as RouterHref)
}

/** The run, or else the automation, whose page is open beside Home. */
export function useAutomationBeside(): string | null {
  const segments: string[] = useSegments()
  const { automation, run } = useGlobalSearchParams<{ automation?: string; run?: string }>()
  return segments[2] === 'automations' ? (run ?? automation ?? null) : null
}

/** Whether a computer's screen is open beside Home; Back then steps through that side first. */
export const useHasBeside = (): boolean => usePathname().startsWith('/h/')

/** Keeps Home's lit row on the tab in view. */
export function useShowBeside(hostId: string, targetId: string, paneKey: string | undefined): void {
  const beside = useIsBesideHome()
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
  const beside = useIsBesideHome()
  const client = usePageBridgeClient()
  const href = useHrefBeside()
  const open = useCallback(() => {
    client.notifyNavigate(href)
  }, [client, href])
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
