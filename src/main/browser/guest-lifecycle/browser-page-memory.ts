import { getBrowserPageIdleDiscard } from './browser-page-idle-discard'
import { BrowserError } from '../browser-error'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { getActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import { readBrowserGuestDiscardProtection } from './manager/registration/browser-guest-discard-protection'
import { waitForBrowserGuestLoad } from './browser-guest-load'
import {
  claims,
  pages,
  retiredGuests,
  renewHeldThrottle,
  type Claim
} from './browser-page-memory-state'
import { forgetBrowserPageAttach, guestLoads } from './browser-page-attach'
export {
  canReserveBrowserPageDiscard,
  reserveBrowserPageDiscard
} from './browser-page-discard-reservation'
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
    holdForAgent(pageId, claim)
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

// Spans an agent's pauses between steps; a page it has left alone goes back to Memory Saver.
export const AGENT_PAGE_HOLD_IDLE_MS = 30 * 60_000

function holdForAgent(pageId: string, claim: Claim): void {
  claim.held = true
  clearTimeout(claim.heldTimer)
  claim.heldTimer = setTimeout(() => releaseAgentHold(pageId, claim), AGENT_PAGE_HOLD_IDLE_MS)
  claim.heldTimer.unref?.()
}

function releaseAgentHold(pageId: string, claim: Claim): void {
  claim.heldTimer = undefined
  if (claims.get(pageId) !== claim) {
    return
  }
  if (claim.operations) {
    holdForAgent(pageId, claim)
    return
  }
  claim.held = false
  const page = pages.get(pageId)
  if (page?.claim !== claim) {
    return
  }
  page.releaseThrottle?.()
  page.releaseThrottle = null
  page.invalidation?.notify()
  // Memory Saver's attempt during the hold was refused; without this the page waits to be shown again.
  getBrowserPageIdleDiscard().rearm(pageId)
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
  holdForAgent(pageId, claim)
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
      clearTimeout(claim.heldTimer)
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
  clearTimeout(claims.get(pageId)?.heldTimer)
  claims.delete(pageId)
  if (!page) {
    return
  }
  page.discardAbort?.abort()
  page.discardAbort = null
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
