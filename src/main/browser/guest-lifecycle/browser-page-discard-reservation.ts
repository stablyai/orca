import { redactBrowserHistorySnapshot } from '../../../shared/browser/navigation/browser-history-redaction'
import { getBrowserPageIdleDiscard } from './browser-page-idle-discard'
import { browserGuestShowsFormPost, canFreeBrowserGuest } from './browser-guest-freeing'
import { refreshBrowserGuestDiscardProtection } from './manager/registration/browser-guest-discard-protection'
import { pages, retiredGuests, type History, type Page } from './browser-page-memory-state'
import {
  attemptBrowserGuestUnload,
  canAttemptBrowserGuestUnload
} from './navigation/browser-guest-unload-policy'
import { noteBrowserPageGuestEvicted } from '../extensions/tabs-and-windows/browser-extension-unloaded-pages'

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
  try {
    if (browserGuestShowsFormPost(guest)) {
      return false
    }
    // pageState restores scroll and form contents; it can hold typed secrets, so it stays in memory only.
    const entries = redactBrowserHistorySnapshot(
      guest.navigationHistory
        .getAllEntries()
        .map((entry) => ({ url: entry.url, title: entry.title, pageState: entry.pageState }))
    )
    const index = guest.navigationHistory.getActiveIndex()
    if (
      !entries.length ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= entries.length ||
      entries.some((entry) => !entry.url)
    ) {
      return false
    }
    history = { entries, index }
  } catch {
    return false
  }
  const abortController = new AbortController()
  page.discardAbort = abortController
  let committed = false
  try {
    // Re-challenge every live frame before unload so silent state (e.g. shadow-DOM PiP) vetoes discard.
    if (
      !(await refreshBrowserGuestDiscardProtection(guest, abortController.signal)) ||
      abortController.signal.aborted
    ) {
      return false
    }
    const outcome = await attemptBrowserGuestUnload(guest, {
      signal: abortController.signal,
      canClose: () =>
        pages.get(pageId) === page &&
        isDiscardable(page, guest) &&
        admitted() &&
        !browserGuestShowsFormPost(guest),
      onDestroyed: () => {
        if (pages.get(pageId) !== page || page.guest !== guest) {
          return
        }
        committed = true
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
