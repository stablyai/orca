import { getBrowserPageIdleDiscard } from './browser-page-idle-discard'
import { BrowserError } from '../browser-error'
import { redactBrowserHistorySnapshot } from '../../../shared/browser/navigation/browser-history-redaction'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { getActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import { readBrowserGuestDiscardProtection } from './manager/registration/browser-guest-discard-protection'
import { waitForBrowserGuestLoad } from './browser-guest-load'
import {
  claims,
  pages,
  retiredGuests,
  renewHeldThrottle,
  type History,
  type Claim
} from './browser-page-memory-state'
import { forgetBrowserPageAttach, guestLoads } from './browser-page-attach'
import { browserGuestShowsFormPost, canFreeBrowserGuest } from './browser-guest-freeing'
import { attemptBrowserGuestUnload } from './navigation/browser-guest-unload-policy'
export {
  prepareBrowserPageAttach,
  admitBrowserPageAttach,
  isBrowserPageAttachMarker,
  associateBrowserPageAttach,
  startBrowserPageAttach,
  hasPendingBrowserPageAttach,
  claimBrowserPageFirstLoad
} from './browser-page-attach'
import { noteBrowserPageClosed } from './browser-page-partition-presence'

export function bindBrowserPageMemoryInvalidation(
  pageId: string,
  guest: Electron.WebContents,
  rendererId: number,
  changed: () => void
): void {
  const page = pages.get(pageId)
  if (page?.guest !== guest || page.rendererId !== rendererId) {
    return
  }
  page.invalidation = {
    guest,
    notify: () => {
      if (pages.get(pageId) === page && page.guest === guest && page.rendererId === rendererId) {
        try {
          changed()
        } catch {
          // A disposed renderer must not fail a page operation's release.
        }
      }
    }
  }
}

export function clearBrowserPageMemoryInvalidation(pageId: string, guestId: number): void {
  const page = pages.get(pageId)
  if (page?.invalidation?.guest.id === guestId) {
    delete page.invalidation
  }
}

/** `freedByOwner`: a This-device guest, which its executor frees without a page-memory entry. */
export function readBrowserMemoryPageDiscardProtection(
  pageId: string,
  guest: Electron.WebContents,
  rendererId: number | undefined,
  freedByOwner = false
): ReturnType<typeof readBrowserGuestDiscardProtection> {
  const protection = readBrowserGuestDiscardProtection(guest)
  if (protection.protection !== 'discardable') {
    return protection
  }
  const page = pages.get(pageId)
  if (!freedByOwner && (!page || page.guest !== guest || page.rendererId !== rendererId)) {
    return { ...protection, protection: 'unknown', reason: 'observer' }
  }
  if (page?.claim.held) {
    return { ...protection, protection: 'protected', reason: 'held' }
  }
  try {
    if (guest.debugger.isAttached()) {
      return { ...protection, protection: 'protected', reason: 'debugger' }
    }
    if (guest.isDevToolsOpened()) {
      return { ...protection, protection: 'protected', reason: 'devtools' }
    }
  } catch {
    return { ...protection, protection: 'unknown', reason: 'observer' }
  }
  return protection
}

export function claimBrowserMemoryPage(
  pageId: string,
  ownership: 'agent' | 'operation' = 'agent'
): () => void {
  let claim = claims.get(pageId)
  if (!claim) {
    claim = { held: false, operations: 0 }
    claims.set(pageId, claim)
  }
  const wasHeld = claim.held
  claim.operations++
  if (ownership === 'agent' && pages.has(pageId) && isAgentRpcCaller(getActiveRpcCaller())) {
    claim.held = true
  }
  const page = pages.get(pageId)
  if (page) {
    renewHeldThrottle(page)
    if (!wasHeld && claim.held) {
      page.invalidation?.notify()
    }
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    claim.operations--
    const current = pages.get(pageId)
    if (!claim.operations && current?.claim === claim) {
      current.invalidation?.notify()
    }
    if (
      !claim.operations &&
      !pages.has(pageId) &&
      claim.pendingRendererId === undefined &&
      claims.get(pageId) === claim
    ) {
      claims.delete(pageId)
    }
  }
}

/** `creatorRendererId` null means the creating renderer is already gone, so nothing is retained. */
export function retainBrowserMemoryPageForAgent(
  pageId: string,
  creatorRendererId?: number | null
): void {
  if (!isAgentRpcCaller(getActiveRpcCaller()) || creatorRendererId === null) {
    return
  }
  const claim: Claim = claims.get(pageId) ?? { held: false, operations: 0 }
  const wasHeld = claim.held
  if (creatorRendererId !== undefined && !pages.has(pageId)) {
    claim.pendingRendererId = creatorRendererId
  }
  claim.held = true
  claims.set(pageId, claim)
  const page = pages.get(pageId)
  if (page) {
    renewHeldThrottle(page)
    if (!wasHeld) {
      page.invalidation?.notify()
    }
  }
}

export function closeBrowserMemoryRenderer(rendererId: number): void {
  for (const [pageId, claim] of claims) {
    if (!pages.has(pageId) && claim.pendingRendererId === rendererId) {
      claims.delete(pageId)
    }
  }
  for (const [pageId, page] of pages) {
    if (page.rendererId === rendererId) {
      closeBrowserMemoryPage(pageId)
    }
  }
}

export function isRetiredBrowserGuest(pageId: string, guestId: number): boolean {
  return pages.get(pageId)?.retired.has(guestId) === true
}

/** Whether a discard reservation would be granted right now, without taking one. */
export function canReserveBrowserPageDiscard(pageId: string, guest: Electron.WebContents): boolean {
  const page = pages.get(pageId)
  return !(
    !page ||
    page.guest !== guest ||
    page.claim.held ||
    page.claim.operations ||
    page.restoring ||
    page.retired.size ||
    !canFreeBrowserGuest(guest)
  )
}

function snapshotBrowserPageHistory(guest: Electron.WebContents): History | null {
  try {
    if (browserGuestShowsFormPost(guest)) {
      return null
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
      return null
    }
    return { entries, index }
  } catch {
    return null
  }
}

export function reserveBrowserPageDiscard(pageId: string, guest: Electron.WebContents): boolean {
  const page = pages.get(pageId)
  if (!page || !canReserveBrowserPageDiscard(pageId, guest)) {
    return false
  }
  const history = snapshotBrowserPageHistory(guest)
  if (!history) {
    return false
  }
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
  return true
}

export async function discardBrowserPage(
  pageId: string,
  guest: Electron.WebContents
): Promise<boolean> {
  const page = pages.get(pageId)
  if (!page || !canReserveBrowserPageDiscard(pageId, guest)) {
    return false
  }
  const history = snapshotBrowserPageHistory(guest)
  if (!history) {
    return false
  }
  let committed = false
  const result = await attemptBrowserGuestUnload(guest, () => {
    if (pages.get(pageId) !== page || page.guest !== guest) {
      return
    }
    committed = true
    page.history = history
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
  })
  return result === 'unloaded' && committed
}

export async function acknowledgeBrowserPageRemoval(
  pageId: string,
  guest: Electron.WebContents,
  rendererId: number
): Promise<boolean> {
  const page = pages.get(pageId)
  const retired = retiredGuests.get(guest.id)
  if (
    !retired ||
    retired.pageId !== pageId ||
    retired.guest !== guest ||
    retired.rendererId !== rendererId
  ) {
    return false
  }
  if (!guest.isDestroyed()) {
    await new Promise<void>((resolve) => {
      guest.once('destroyed', resolve)
      guest.close({ waitForBeforeUnload: false })
    })
  }
  if (page?.retired.delete(guest.id)) {
    page.invalidation?.notify()
  }
  retiredGuests.delete(guest.id)
  getBrowserPageIdleDiscard().destroyed(pageId, guest.id)
  return true
}

export function closeBrowserMemoryPage(pageId: string): void {
  getBrowserPageIdleDiscard().close(pageId)
  const page = pages.get(pageId)
  claims.delete(pageId)
  if (!page) {
    return
  }
  page.releaseThrottle?.()
  forgetBrowserPageAttach(page)
  page.history = null
  pages.delete(pageId)
  noteBrowserPageClosed(page.partition)
  for (const retired of page.retired.values()) {
    if (!retired.guest.isDestroyed()) {
      retired.guest.close({ waitForBeforeUnload: false })
    }
  }
}

export const browserMemoryGeneration = (pageId: string) => pages.get(pageId)?.generation

export async function waitForBrowserPageReady(
  pageId: string,
  guest: Electron.WebContents,
  recoverFromLoadError = false
): Promise<void> {
  if (isRetiredBrowserGuest(pageId, guest.id)) {
    throw new BrowserError('browser_no_tab', 'The browser page is restoring')
  }
  const page = pages.get(pageId)
  const load = guestLoads.get(guest)
  if (load) {
    try {
      await load
    } catch (error) {
      if (!recoverFromLoadError) {
        throw error
      }
    }
  } else if (page?.history && !recoverFromLoadError) {
    throw new BrowserError(
      'browser_navigation_failed',
      'The browser page could not be restored. Try reloading it.'
    )
  } else if (guest.isLoadingMainFrame()) {
    await waitForBrowserGuestLoad(guest)
  }
}
