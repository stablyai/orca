import { observeBrowserPageHistoryRestore } from './browser-page-history-restore'
import { getBrowserPageIdleDiscard } from './browser-page-idle-discard'
import { randomUUID } from 'node:crypto'
import { BrowserError } from '../browser-error'
import { waitForBrowserGuestLoad } from './browser-guest-load'
import { browserNavigationError } from './browser-navigation-error'
import { createKagiPrivateNavigationQueue } from '../../../shared/browser/navigation/kagi-private-navigation-queue'
import { redactKagiSessionToken } from '../../../shared/browser/navigation/browser-url'
import {
  claims,
  pages,
  retiredGuests,
  renewHeldThrottle,
  type Page
} from './browser-page-memory-state'
import { noteBrowserPageClosed, noteBrowserPageOpened } from './browser-page-partition-presence'
import { recordBrowserPageFirstLoad } from './browser-page-first-load'
export { claimBrowserPageFirstLoad } from './browser-page-first-load'

type Attach = {
  pageId: string
  page: Page
  url: string
  token: string
  admitted: boolean
  pendingRestore?: PromiseWithResolvers<boolean>
  /** Asked for after the first prepare (an address entered while the page waited to exist). */
  requested?: boolean
  httpReferrer?: Electron.Referrer
}
const attachments = new Map<string, Attach>()
const privateNavigations = createKagiPrivateNavigationQueue()
export const guestLoads = new WeakMap<Electron.WebContents, Promise<void>>()
let generation = 0
const MARKER = 'data:text/html,orca-browser-attach-'
let admittedAttach: Attach | null = null

export function prepareBrowserPageAttach(
  pageId: string,
  rendererId: number,
  partition: string,
  url: string,
  explicitlyRequested = false,
  httpReferrer?: Electron.Referrer
): string {
  let page = pages.get(pageId)
  if (page && (page.rendererId !== rendererId || page.partition !== partition)) {
    page.discardAbort?.abort()
    page.discardAbort = null
    page.releaseThrottle?.()
    page.releaseThrottle = null
    page.guest = null
    page.restoring = null
    page.rendererId = rendererId
    if (page.partition !== partition) {
      page.history = null
      noteBrowserPageOpened(partition)
      noteBrowserPageClosed(page.partition)
    }
    page.partition = partition
  }
  if (!page) {
    page = {
      generation: ++generation,
      rendererId,
      partition,
      guest: null,
      claim: claims.get(pageId) ?? { held: false, operations: 0 },
      releaseThrottle: null,
      history: null,
      restoring: null,
      retired: new Map(),
      token: null
    }
    claims.set(pageId, page.claim)
    pages.set(pageId, page)
    noteBrowserPageOpened(partition)
  }
  delete page.claim.pendingRendererId
  const previous = page.token ? attachments.get(page.token) : undefined
  if (page.token) {
    previous?.pendingRestore?.resolve(false)
    attachments.delete(page.token)
    privateNavigations.discard(page.token)
  }
  const token = randomUUID()
  page.token = token
  const safeUrl = redactKagiSessionToken(url)
  const requested =
    explicitlyRequested ||
    (previous !== undefined &&
      !previous.admitted &&
      (previous.requested || previous.url !== safeUrl || url !== safeUrl))
  const keepRef =
    httpReferrer &&
    !explicitlyRequested &&
    (!previous || previous.admitted || (!previous.requested && previous.url === safeUrl))
  privateNavigations.queue(token, url)
  const attach: Attach = { pageId, page, url: safeUrl, token, admitted: false, requested }
  if (keepRef) {
    attach.httpReferrer = httpReferrer
  }
  attachments.set(token, attach)
  return MARKER + token
}

export function deferBrowserPageAttach(marker: string, restore: Promise<void>): void {
  const attach = attachments.get(marker.slice(MARKER.length))
  if (attach && !attach.admitted) {
    // A timed-out marker can only signal readiness. A fresh prepare must recheck session policy.
    privateNavigations.discard(attach.token)
    delete attach.httpReferrer
    const pending = Promise.withResolvers<boolean>()
    attach.pendingRestore = pending
    void pending.promise.catch(() => {})
    void restore.then(() => pending.resolve(true), pending.reject)
  }
}

export async function waitForBrowserPageRestore(
  marker: string,
  rendererId: number
): Promise<boolean> {
  const token = marker.slice(MARKER.length)
  const attach = attachments.get(token)
  if (
    !marker.startsWith(MARKER) ||
    !attach?.pendingRestore ||
    attach.page.rendererId !== rendererId
  ) {
    return false
  }
  return (await attach.pendingRestore.promise) && attachments.get(token) === attach
}

export function admitBrowserPageAttach(
  src: string,
  rendererId: number,
  partition: string
): string | null {
  if (!src.startsWith(MARKER)) {
    return null
  }
  const token = src.slice(MARKER.length)
  const attach = attachments.get(token)
  if (
    !attach ||
    attach.page.rendererId !== rendererId ||
    attach.page.partition !== partition ||
    pages.get(attach.pageId) !== attach.page ||
    attach.page.token !== token ||
    attach.pendingRestore ||
    attach.admitted
  ) {
    throw new Error('Invalid browser page attach')
  }
  // A second will-attach cannot consume an admitted marker.
  attach.admitted = true
  admittedAttach = attach
  // Electron creates the guest synchronously after will-attach-webview returns.
  queueMicrotask(() => {
    if (admittedAttach === attach) {
      admittedAttach = null
    }
  })
  return token
}

export function isBrowserPageAttachMarker(src: string): boolean {
  return src.startsWith(MARKER)
}
/** Called before policy installation and any guest navigation. */
export function associateBrowserPageAttach(guest: Electron.WebContents): boolean {
  const attach = admittedAttach
  if (
    !attach ||
    guest.getType() !== 'webview' ||
    guest.hostWebContents?.id !== attach.page.rendererId
  ) {
    return false
  }
  admittedAttach = null
  attachments.delete(attach.token)
  if (pages.get(attach.pageId) !== attach.page || attach.page.token !== attach.token) {
    privateNavigations.discard(attach.token)
    guest.close({ waitForBeforeUnload: false })
    return false
  }
  attach.page.token = null
  attach.page.releaseThrottle?.()
  attach.page.releaseThrottle = null
  attach.page.guest = guest
  renewHeldThrottle(attach.page)
  guest.once('destroyed', () => {
    privateNavigations.discard(attach.token)
    pendingLoads.delete(guest)
    getBrowserPageIdleDiscard().destroyed(attach.pageId, guest.id)
    if (attach.page.retired.delete(guest.id)) {
      attach.page.invalidation?.notify()
    }
    retiredGuests.delete(guest.id)
    if (attach.page.guest === guest) {
      attach.page.releaseThrottle?.()
      attach.page.releaseThrottle = null
      attach.page.guest = null
    }
  })
  pendingLoads.set(guest, attach)
  return true
}
const pendingLoads = new WeakMap<Electron.WebContents, Attach>()

/** Route pages call this only after their existing main-owned navigation grant. */
export function startBrowserPageAttach(guest: Electron.WebContents, url?: string): boolean {
  const attach = pendingLoads.get(guest)
  if (!attach) {
    return false
  }
  pendingLoads.delete(guest)
  const page = attach.page
  const snapshot = page.history
  const navigationUrl = privateNavigations.take(attach.token, attach.url)
  observeBrowserPageHistoryRestore(attach.pageId, page, guest)
  const restore = (): Promise<void> =>
    guest.navigationHistory.restore({ entries: snapshot!.entries, index: snapshot!.index })
  const firstLoad = (): Promise<void> => {
    if (!snapshot) {
      return attach.httpReferrer && (!url || redactKagiSessionToken(url) === attach.url)
        ? guest.loadURL(url ?? navigationUrl, { httpReferrer: attach.httpReferrer })
        : guest.loadURL(url ?? navigationUrl)
    }
    if (!attach.requested) {
      return restore()
    }
    // The back list comes back, then the entered address loads after it, as a new navigation would.
    void restore().catch(() => {})
    return guest.loadURL(navigationUrl)
  }
  const promise = waitForBrowserGuestLoad(guest, firstLoad)
    .catch((error: unknown) => {
      throw browserNavigationError(error, url ?? navigationUrl)
    })
    .then(() => {
      if (pages.get(attach.pageId) !== page || page.guest !== guest) {
        throw new Error('Browser page replaced')
      }
      if (snapshot && page.history === snapshot) {
        throw new BrowserError(
          'browser_navigation_failed',
          'The browser page could not be restored. Try reloading it.'
        )
      }
    })
  page.restoring = promise
  guestLoads.set(guest, promise)
  // A page attaches only after its profile's extensions had their wait, so a second load adds nothing.
  if (!snapshot) {
    recordBrowserPageFirstLoad(guest, url ?? navigationUrl, promise)
  }
  void promise
    .catch(() => {})
    .finally(() => {
      if (page.restoring === promise) {
        page.restoring = null
        page.invalidation?.notify()
      }
      if (guestLoads.get(guest) === promise) {
        guestLoads.delete(guest)
      }
    })
  return true
}

export function forgetBrowserPageAttach(page: Page): void {
  if (page.token) {
    attachments.get(page.token)?.pendingRestore?.resolve(false)
    attachments.delete(page.token)
    privateNavigations.discard(page.token)
  }
  if (page.guest) {
    const pending = pendingLoads.get(page.guest)
    if (pending) {
      privateNavigations.discard(pending.token)
      pendingLoads.delete(page.guest)
    }
  }
}

export function cancelAdmittedBrowserPageAttach(token: string): string | null {
  const attach = attachments.get(token)
  if (!attach || attach.page.token !== token || pages.get(attach.pageId) !== attach.page) {
    return null
  }
  if (admittedAttach === attach) {
    admittedAttach = null
  }
  attach.page.token = null
  attachments.delete(token)
  privateNavigations.discard(token)
  return attach.pageId
}

export function discardPendingBrowserPageAttach(guest: Electron.WebContents): string | null {
  const pending = pendingLoads.get(guest)
  if (!pending) {
    return null
  }
  pendingLoads.delete(guest)
  privateNavigations.discard(pending.token)
  return pages.get(pending.pageId) === pending.page &&
    pending.page.guest === guest &&
    !pending.page.token
    ? pending.pageId
    : null
}

export const hasPendingBrowserPageAttach = (guest: Electron.WebContents): boolean =>
  pendingLoads.has(guest)
