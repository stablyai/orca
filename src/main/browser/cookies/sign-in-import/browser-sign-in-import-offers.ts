import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import {
  BROWSER_SIGN_IN_IMPORT_OFFER_CHANGED_CHANNEL,
  type BrowserSignInImportOffer,
  type BrowserSignInImportOfferAction,
  type BrowserSignInImportOfferChangedEvent
} from '../../../../shared/browser/cookies/browser-sign-in-import-offer'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import {
  onBrowserGuestSemanticVisibilityChanged,
  readBrowserGuestSemanticVisibility
} from '../../guest-lifecycle/manager/registration/browser-guest-idle-protection'
import { pageShowsSignInField, signInPageMatch } from './browser-sign-in-page'
import { findSiteCookieSource, forgetSiteCookieSource } from './browser-sign-in-import-sources'
import {
  isSignInImportQuiet,
  lastSignInCookieImportAt,
  quietSignInImport,
  setSignInCookieImportListener,
  signInImportJarForSession,
  type SignInImportJar
} from './browser-sign-in-import-memory'
import {
  browserSignInImportEnabled as suggestionsEnabled,
  markBrowserSignInImportOffersLoaded
} from './browser-sign-in-import-settings'

type PublishedOffer = {
  offer: BrowserSignInImportOffer
  renderer: WebContents
  jar: SignInImportJar
  guestId: number
  newestCookieAt: number
}

type FreshnessCheck = { partition: string; site: string; newestCookieAt: number; stale: boolean }
type OfferResponse = {
  browserPageId: string
  offerId: string
  action: BrowserSignInImportOfferAction
}

const SETTLE_DELAY_MS = 300
// Single-page sign-in forms often render after the load event.
const LATE_FORM_RECHECK_MS = 1500

const publishedByPageId = new Map<string, PublishedOffer>()
// Offers withdrawn by a matching import remain confirmable by the banner until the page moves on.
const importedByPageId = new Map<string, PublishedOffer>()
const pendingTimerByGuestId = new Map<number, ReturnType<typeof setTimeout>>()
// Bumped by every navigation and evaluation, so only the newest evaluation of a guest publishes.
const generationByGuestId = new Map<number, number>()
const attachedGuests = new Map<number, WebContents>()
const inFlightChecks = new Set<FreshnessCheck>()

const isVisible = (guest: WebContents): boolean =>
  readBrowserGuestSemanticVisibility(guest) === true
const hasOffer = (pageId: string | undefined, site: string): boolean =>
  pageId !== undefined && publishedByPageId.get(pageId)?.offer.site === site

markBrowserSignInImportOffersLoaded()
// Hidden or newly-registered sign-in tabs defer scanning until the person actually views them.
onBrowserGuestSemanticVisibilityChanged((guest) => {
  if (!guest.isDestroyed() && attachedGuests.has(guest.id)) {
    if (!isVisible(guest)) {
      clearPendingTimer(guest.id)
    } else if (!guest.isLoadingMainFrame()) {
      schedule(guest)
    }
  }
})
setSignInCookieImportListener((partition, sites, at) => {
  const imported = new Set(sites)
  const stale = (part: string, site: string, newestAt: number): boolean =>
    part === partition && newestAt <= at && imported.has(site)
  for (const check of inFlightChecks) {
    check.stale ||= stale(check.partition, check.site, check.newestCookieAt)
  }
  withdrawMatching((p) => stale(p.jar.partition, p.offer.site, p.newestCookieAt), true)
})

function send(renderer: WebContents, event: BrowserSignInImportOfferChangedEvent): void {
  try {
    if (!renderer.isDestroyed()) {
      renderer.send(BROWSER_SIGN_IN_IMPORT_OFFER_CHANGED_CHANNEL, event)
    }
  } catch {
    // The renderer can go between the check and the send.
  }
}

function clearPendingTimer(guestId: number): void {
  clearTimeout(pendingTimerByGuestId.get(guestId))
  pendingTimerByGuestId.delete(guestId)
}

function withdrawMatching(
  matches: (published: PublishedOffer) => boolean,
  recordAsImported: boolean = false
): void {
  for (const [browserPageId, published] of publishedByPageId) {
    if (matches(published)) {
      publishedByPageId.delete(browserPageId)
      if (recordAsImported) {
        importedByPageId.set(browserPageId, published)
      }
      send(published.renderer, { browserPageId, offer: null })
    }
  }
}

function withdrawAll(): void {
  importedByPageId.clear()
  withdrawMatching(() => true)
}

function withdrawForGuest(guestId: number, importedOnly: boolean = false): void {
  for (const [browserPageId, published] of importedByPageId) {
    if (published.guestId === guestId) {
      importedByPageId.delete(browserPageId)
    }
  }
  if (!importedOnly) {
    withdrawMatching((published) => published.guestId === guestId)
  }
}

function nextGeneration(guestId: number): number {
  const generation = (generationByGuestId.get(guestId) ?? 0) + 1
  generationByGuestId.set(guestId, generation)
  return generation
}

function stillOfferable(guest: WebContents, site: string, generation: number): boolean {
  return (
    !guest.isDestroyed() &&
    generationByGuestId.get(guest.id) === generation &&
    suggestionsEnabled() &&
    isVisible(guest) &&
    !browserManager.control.isAgentLeadingGuest(guest.id) &&
    signInPageMatch(guest.getURL())?.site === site
  )
}

async function evaluate(guest: WebContents): Promise<void> {
  if (guest.isDestroyed() || !isVisible(guest)) {
    return
  }
  const match = suggestionsEnabled() ? signInPageMatch(guest.getURL()) : null
  if (!match) {
    withdrawForGuest(guest.id)
    return
  }
  const { site } = match
  const context = browserManager.getRendererContextForGuest(guest.id)
  // Never on pages an agent drives or drove since the person last touched them.
  if (
    !context ||
    browserManager.control.isAgentLeadingGuest(guest.id) ||
    hasOffer(context.browserPageId, site)
  ) {
    return
  }
  const generation = nextGeneration(guest.id)
  const jar = signInImportJarForSession(guest.session)
  if (!jar || (await isSignInImportQuiet(jar, site))) {
    return
  }
  if (match.needsField && !(await pageShowsSignInField(guest))) {
    await new Promise((resolve) => setTimeout(resolve, LATE_FORM_RECHECK_MS))
    if (!stillOfferable(guest, site, generation) || !(await pageShowsSignInField(guest))) {
      return
    }
  }
  const source = await findSiteCookieSource(site)
  if (!source) {
    return
  }
  const { newestCookieAt, ...offerSource } = source
  const check = { partition: jar.partition, site, newestCookieAt, stale: false }
  inFlightChecks.add(check)
  try {
    // Nothing new since this jar last imported: what it got already didn't sign the person in.
    const lastImportAt = await lastSignInCookieImportAt(jar.partition, site)
    if (
      (lastImportAt !== null && newestCookieAt <= lastImportAt) ||
      (await isSignInImportQuiet(jar, site))
    ) {
      return
    }
    const current = browserManager.getRendererContextForGuest(guest.id)
    if (
      check.stale ||
      current?.browserPageId !== context.browserPageId ||
      !stillOfferable(guest, site, generation) ||
      publishedByPageId.get(current.browserPageId)?.offer.site === site
    ) {
      return
    }
    const offer: BrowserSignInImportOffer = { offerId: randomUUID(), site, source: offerSource }
    const { browserPageId, renderer } = current
    importedByPageId.delete(browserPageId)
    publishedByPageId.set(browserPageId, {
      offer,
      renderer,
      jar,
      guestId: guest.id,
      newestCookieAt
    })
    send(renderer, { browserPageId, offer })
  } finally {
    inFlightChecks.delete(check)
  }
}

function schedule(guest: WebContents): void {
  clearPendingTimer(guest.id)
  if (guest.isDestroyed()) {
    return
  }
  const match = suggestionsEnabled() ? signInPageMatch(guest.getURL()) : null
  if (!match) {
    withdrawForGuest(guest.id)
    return
  }
  const pageId = browserManager.getRendererContextForGuest(guest.id)?.browserPageId
  if (!isVisible(guest) || hasOffer(pageId, match.site)) {
    return
  }
  const timer = setTimeout(() => {
    pendingTimerByGuestId.delete(guest.id)
    void evaluate(guest).catch(() => {})
  }, SETTLE_DELAY_MS)
  pendingTimerByGuestId.set(guest.id, timer)
}

/** Watches a browsing guest for sign-in pages; cheap until a visible URL looks like one. */
export function attachBrowserSignInImportGuest(guest: WebContents): void {
  const guestId = guest.id
  attachedGuests.set(guestId, guest)
  guest.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      clearPendingTimer(guestId)
      nextGeneration(guestId)
      withdrawForGuest(guestId)
    }
  })
  guest.on('did-stop-loading', () => schedule(guest))
  guest.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) {
      withdrawForGuest(guestId, true)
      nextGeneration(guestId)
      schedule(guest)
    }
  })
  guest.once('destroyed', () => {
    attachedGuests.delete(guestId)
    clearPendingTimer(guestId)
    generationByGuestId.delete(guestId)
    withdrawForGuest(guestId)
  })
  if (!guest.isLoadingMainFrame() && guest.getURL()) {
    schedule(guest)
  }
}

export function onBrowserSignInImportEnabledChanged(enabled: boolean): void {
  if (!enabled) {
    for (const guestId of attachedGuests.keys()) {
      clearPendingTimer(guestId)
      nextGeneration(guestId)
    }
    withdrawAll()
    return
  }
  for (const guest of attachedGuests.values()) {
    if (!guest.isDestroyed() && isVisible(guest) && !guest.isLoadingMainFrame()) {
      schedule(guest)
    }
  }
}

export function listBrowserSignInImportOffers(
  renderer: WebContents
): BrowserSignInImportOfferChangedEvent[] {
  if (!suggestionsEnabled()) {
    withdrawAll()
    return []
  }
  withdrawMatching((published) => browserManager.control.isAgentLeadingGuest(published.guestId))
  return [...publishedByPageId]
    .filter(([, published]) => published.renderer.id === renderer.id)
    .map(([browserPageId, published]) => ({ browserPageId, offer: published.offer }))
}

export function respondToBrowserSignInImportOffer(
  renderer: WebContents,
  { browserPageId, offerId, action }: OfferResponse
): boolean {
  const published =
    publishedByPageId.get(browserPageId) ??
    (action === 'imported' ? importedByPageId.get(browserPageId) : undefined)
  if (!published || published.renderer.id !== renderer.id || published.offer.offerId !== offerId) {
    return false
  }
  const stillPublished = publishedByPageId.delete(browserPageId)
  importedByPageId.delete(browserPageId)
  if (!suggestionsEnabled() || browserManager.control.isAgentLeadingGuest(published.guestId)) {
    if (stillPublished) {
      send(published.renderer, { browserPageId, offer: null })
    }
    return false
  }
  const remember = action === 'never'
  quietSignInImport(published.jar, published.offer.site, remember)
  if (action === 'imported') {
    forgetSiteCookieSource(published.offer.site)
  }
  // Withdraw matching offers open in sibling tabs covered by the same quiet scope.
  const scopeKey = remember ? 'declineKey' : 'partition'
  withdrawMatching(
    (other) =>
      other.offer.site === published.offer.site && other.jar[scopeKey] === published.jar[scopeKey]
  )
  return true
}
