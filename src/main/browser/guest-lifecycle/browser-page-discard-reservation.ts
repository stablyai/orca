import { getBrowserPageIdleDiscard } from './browser-page-idle-discard'
import { browserGuestShowsFormPost, canFreeBrowserGuest } from './browser-guest-freeing'
import { captureBrowserGuestHistory } from './browser-guest-history-snapshot'
import { refreshBrowserGuestDiscardProtection } from './manager/registration/browser-guest-discard-protection'
import { pages, retiredGuests, type History, type Page } from './browser-page-memory-state'
import {
  attemptBrowserGuestUnload,
  canAttemptBrowserGuestUnload
} from './navigation/browser-guest-unload-policy'
import {
  markBrowserPageGuestEvicting,
  noteBrowserPageGuestEvicted
} from '../extensions/tabs-and-windows/browser-extension-unloaded-pages'

/** Whether a discard reservation would be granted right now, without taking one. */
export function canReserveBrowserPageDiscard(pageId: string, guest: Electron.WebContents): boolean {
  const page = pages.get(pageId)
  return Boolean(
    page && !page.discardAbort && canAttemptBrowserGuestUnload(guest) && isDiscardable(page, guest)
  )
}

function isDiscardable(page: Page, guest: Electron.WebContents): boolean {
  return !(
    page.guest !== guest ||
    page.claim.held ||
    page.claim.operations ||
    page.restoring ||
    page.retired.size ||
    !canFreeBrowserGuest(guest)
  )
}

export async function reserveBrowserPageDiscard(
  pageId: string,
  guest: Electron.WebContents,
  admitted: () => boolean = () => true
): Promise<boolean> {
  const page = pages.get(pageId)
  if (!page || !canReserveBrowserPageDiscard(pageId, guest)) {
    return false
  }
  let history: History
  const abortController = new AbortController()
  page.discardAbort = abortController
  let committed = false
  try {
    const outcome = await attemptBrowserGuestUnload(guest, {
      signal: abortController.signal,
      prepare: async (signal) => {
        if (browserGuestShowsFormPost(guest)) {
          return false
        }
        const captured = captureBrowserGuestHistory(guest)
        if (!captured) {
          return false
        }
        history = captured
        return refreshBrowserGuestDiscardProtection(guest, signal)
      },
      canClose: () =>
        pages.get(pageId) === page &&
        admitted() &&
        isDiscardable(page, guest) &&
        !browserGuestShowsFormPost(guest),
      onDestroyed: () => {
        if (pages.get(pageId) !== page || page.guest !== guest) {
          return
        }
        committed = true
        markBrowserPageGuestEvicting(pageId)
        page.history = history
        page.retired.set(guest.id, { guest, rendererId: page.rendererId })
        retiredGuests.set(guest.id, { pageId, guest, rendererId: page.rendererId })
        page.guest = null
        getBrowserPageIdleDiscard().retired(pageId, guest.id)
        delete page.invalidation
        const releaseThrottle = page.releaseThrottle
        page.releaseThrottle = null
        try {
          releaseThrottle?.()
        } catch {
          console.warn('[BrowserManager] Retired guest throttle release failed')
        }
      }
    })
    if (outcome === 'destroyed' && committed) {
      noteBrowserPageGuestEvicted(pageId)
      return true
    }
    return false
  } finally {
    if (page.discardAbort === abortController) {
      page.discardAbort = null
    }
  }
}
