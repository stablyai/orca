import { createContext, useSyncExternalStore } from 'react'
import type { Href } from 'expo-router'
import { createListenerSet } from '#shared/collections/listener-set'
import { holdSessionLeave } from '../session/session-leave-guard'

/** A computer's screen beside Home's list. */
export type Beside = {
  href: Href
  hostId: string
  worktreeId: string
  paneKey: string
  /** Has the app open it over Home instead, in that computer's own page. */
  openOverHome: () => void
}

/** True for the screens beside Home, which lead to one another in place. */
export const BesideHomeContext = createContext(false)

let opener: ((next: Beside) => void) | null = null
let shown: Beside | null = null
const listeners = createListenerSet()

/** Set while Home stands beside the screens it opens; they then open there rather than over it. */
export function setOpensBeside(next: ((opened: Beside) => void) | null): void {
  opener = next
}

/** Opens a computer's screen beside Home, in the place of the one there; false when the app should open it. */
export function openBeside(next: Beside): boolean {
  if (opener === null) {
    return false
  }
  // An unsaved note asks first, and keeps its screen until it is answered.
  if (!holdSessionLeave()) {
    showBeside(next)
    opener(next)
  }
  return true
}

const SCREEN_HREF = /^\/h\/([^/?#]+)(?:\/[^/?#]+\/([^/?#]+))?/

export function openHrefBeside(href: string, openOverHome: () => void): boolean {
  const [, host, worktree = ''] = SCREEN_HREF.exec(href) ?? []
  return (
    host !== undefined &&
    openBeside({
      href: href as Href,
      hostId: decodeURIComponent(host),
      worktreeId: decodeURIComponent(worktree),
      paneKey: new URLSearchParams(href.split('?')[1] ?? '').get('paneKey') ?? '',
      openOverHome
    })
  )
}

/** What stands beside Home now, so its row can say so. */
export function showBeside(next: Beside | null): void {
  shown = next
  listeners.notify()
}

export const shownBeside = (): Beside | null => shown

/** Whether this row's screen is the one beside the list. */
export function useIsBeside(
  hostId: string | undefined,
  worktreeId: string,
  paneKey?: string
): boolean {
  return useSyncExternalStore(
    listeners.subscribe,
    () =>
      shown !== null &&
      shown.hostId === hostId &&
      shown.worktreeId === worktreeId &&
      (paneKey === undefined || shown.paneKey === '' || shown.paneKey === paneKey)
  )
}
