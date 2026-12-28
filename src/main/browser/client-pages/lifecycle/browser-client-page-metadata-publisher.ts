import {
  redactExtensionClientPageMetadata,
  type BrowserClientPageMetadataParams
} from '#shared/browser/client-hosting/browser-client-page-metadata-protocol'
import type { BrowserGuestMetadata } from '#shared/browser/guest-lifecycle/browser-guest-metadata'
import { isBlankBrowserUrl } from '#shared/browser/browser-blank-page'
import { browserNavigationLeavesFaviconOrigin } from '#shared/browser/browser-favicon-url'
import { getBrowserDisplayTitle } from '#shared/browser/browser-display-title'
import { errorMessage } from '#shared/errors/error-message'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BrowserRoutePageGuestIdentity } from '../../routing/guest-authority/browser-route-page-authority'
import { updateBrowserClientPageInventoryCurrentUrl } from './browser-client-page-inventory'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

// Each send makes the server save and re-list the page's workspace. A page load takes three or four.
const WATCHED: SendRate = { burst: 5, refillMs: 500 }
// A page can reload or rewrite its title for as long as it is open, with nobody looking at it.
const UNWATCHED: SendRate = { burst: 10, refillMs: 10_000 }
// 0.5, 1, 2 then 4 s: the server refuses a page until it has taken in the command that placed it.
const SEND_RETRIES = 4
const RETRY_MS = 500
// The lease carries 32 requests at once, and its command results need room beside these.
const MAX_SENDS_IN_FLIGHT = 8
const MAX_URL_LENGTH = 8192
const MAX_TITLE_LENGTH = 4096

export type BrowserClientPageGuestDetails = BrowserGuestMetadata & {
  /** Where someone sent it, while that loads. Not published: another page is still shown. */
  openingUrl: string | null
  /** Undefined while a new guest has not said. */
  icon: string | null | undefined
  /** Shown in a window here, or streamed to another device. */
  watched: boolean
}

export type BrowserClientPageMetadataSource = {
  /** Reports the page id whenever a guest's details, or whether it is watched, change. */
  observe(listener: (browserPageId: string) => void): () => void
  read(registration: BrowserRoutePageGuestIdentity): BrowserClientPageGuestDetails | null
  /** Sent on the host lease, which is the only connection the server takes page details from. */
  publish(
    params: BrowserClientPageMetadataParams,
    /** Nobody asked for it, so it must not hold an idle WSL host awake. */
    idlePassive: boolean
  ): Promise<{ accepted: boolean }>
}

type PageDetails = Omit<BrowserClientPageMetadataParams, 'revision'>

type SendRate = { burst: number; refillMs: number }
type SendBudget = { left: number; refilledAt: number }

type PublishState = {
  /** The last details sent, and whether the server took them. */
  sent?: PageDetails
  delivered: boolean
  /** False while a new or remade guest has only shown its blank first document. */
  hasAddress: boolean
  /** The address the page had before this guest; the server may still hold its icon. */
  addressBefore?: string
  /** The address that failed to load, which the guest never commits. */
  failed?: { url: string; navigationRevision: number }
  queued: boolean
  inFlight: boolean
  changedInFlight: boolean
  budget: SendBudget
  unwatchedBudget: SendBudget
  failures: number
  retryAt: number
  /** A command ran or its result was refused, so the next send goes out at the watched rate. */
  prompt: boolean
  timer?: ReturnType<typeof setTimeout>
}

// The server drops revisions it has passed, so every lease in this process shares one count.
let lastRevision = 0

/** Tells the server each hosted page's address, title and icon, shown in a window here or not. */
export class BrowserClientPageMetadataPublisher {
  // Keyed by the page record: closing a page or its host drops its state with it.
  private readonly states = new WeakMap<BrowserClientRetainedPage, PublishState>()
  private sendsInFlight = 0
  private readonly waitingForRoom = new Set<string>()
  /** Relinquishes the pages: nothing is sent for them again. */
  readonly dispose: () => void

  constructor(
    private readonly source: BrowserClientPageMetadataSource | undefined,
    private readonly pages: ReadonlyMap<string, BrowserClientRetainedPage>,
    /** False while the page's guest or placement is still being set up. */
    private readonly isSettled: (browserPageId: string) => boolean
  ) {
    this.dispose = source?.observe((browserPageId) => this.changed(browserPageId)) ?? (() => {})
  }

  /** After a reconnect: whatever could not be sent while the lease was down. */
  sendUnsent(): void {
    for (const browserPageId of this.pages.keys()) {
      this.commandSettled(browserPageId)
    }
  }

  /** A command can place the page anew or act on it, so what it changed is sent and retried afresh. */
  commandSettled(browserPageId: string): void {
    const page = this.readPage(browserPageId)
    if (page) {
      const state = this.stateOf(page)
      state.failures = 0
      state.retryAt = 0
      state.prompt = true
      this.changed(browserPageId)
    }
  }

  changed(browserPageId: string): void {
    const page = this.readPage(browserPageId)
    if (!page) {
      return
    }
    const state = this.stateOf(page)
    // Read before any wait: a remade page reopens at this address even if the server never heard it.
    this.recordDetails(page, state)
    if (state.inFlight) {
      state.changedInFlight = true
      return
    }
    if (state.queued) {
      return
    }
    state.queued = true
    // The icon a navigation drops is cleared by a later listener of the same event.
    queueMicrotask(() => {
      state.queued = false
      this.send(browserPageId, page, state)
    })
  }

  private readPage(browserPageId: string): BrowserClientRetainedPage | undefined {
    const page = this.pages.get(browserPageId)
    return page && !page.retiring && !page.reconciling && this.isSettled(browserPageId)
      ? page
      : undefined
  }

  private send(browserPageId: string, page: BrowserClientRetainedPage, state: PublishState): void {
    clearTimeout(state.timer)
    state.timer = undefined
    if (!this.source || state.inFlight || this.readPage(browserPageId) !== page) {
      return
    }
    const read = this.recordDetails(page, state)
    if (!read || (state.delivered && state.sent && samePageDetails(state.sent, read.details))) {
      state.prompt = false
      return
    }
    const { details, watched } = read
    if (this.sendsInFlight >= MAX_SENDS_IN_FLIGHT) {
      this.waitingForRoom.add(browserPageId)
      return
    }
    const waitMs =
      state.sent?.url === details.url && state.retryAt > performance.now()
        ? state.retryAt - performance.now()
        : watched || state.prompt
          ? takeSend(state.budget, WATCHED)
          : takeSend(state.unwatchedBudget, UNWATCHED)
    if (waitMs > 0) {
      this.sendAfter(waitMs, browserPageId, page, state)
      return
    }
    state.sent = details
    state.delivered = true
    state.prompt = false
    state.inFlight = true
    this.sendsInFlight += 1
    void this.source
      .publish({ ...details, revision: ++lastRevision }, !watched)
      .then(({ accepted }) => {
        if (!accepted) {
          throw new Error('browser_client_page_metadata_revision_stale')
        }
        state.failures = 0
        state.retryAt = 0
      })
      .catch((error: unknown) => {
        state.delivered = false
        state.failures += 1
        if (state.failures <= SEND_RETRIES) {
          const waitMs = RETRY_MS * 2 ** (state.failures - 1)
          state.prompt = true
          state.retryAt = performance.now() + waitMs
          this.sendAfter(waitMs, browserPageId, page, state)
        } else if (state.failures === SEND_RETRIES + 1) {
          console.warn('[browser-client-page] metadata publish did not land:', {
            browserPageId,
            reason: errorMessage(error)
          })
        }
      })
      .finally(() => {
        state.inFlight = false
        this.sendsInFlight -= 1
        if (state.changedInFlight) {
          state.changedInFlight = false
          this.changed(browserPageId)
        }
        this.sendWaiting()
      })
  }

  /** Goes on past pages with nothing left to send, or no other finished send would wake the rest. */
  private sendWaiting(): void {
    for (const browserPageId of this.waitingForRoom) {
      if (this.sendsInFlight >= MAX_SENDS_IN_FLIGHT) {
        return
      }
      this.waitingForRoom.delete(browserPageId)
      const page = this.readPage(browserPageId)
      if (page) {
        this.send(browserPageId, page, this.stateOf(page))
      }
    }
  }

  private sendAfter(
    waitMs: number,
    browserPageId: string,
    page: BrowserClientRetainedPage,
    state: PublishState
  ): void {
    state.timer = setTimeout(() => this.send(browserPageId, page, state), Math.ceil(waitMs))
    state.timer.unref?.()
  }

  private recordDetails(
    page: BrowserClientRetainedPage,
    state: PublishState
  ): { details: PageDetails; watched: boolean } | null {
    const guest = this.source?.read(page.registration)
    if (!guest) {
      return null
    }
    if (guest.loadError) {
      state.failed = {
        url: guest.loadError.validatedUrl,
        navigationRevision: guest.navigationRevision
      }
    } else if (!guest.loading || state.failed?.navigationRevision !== guest.navigationRevision) {
      state.failed = undefined
    }
    // Until a retry commits, the guest still names the document from before the failure.
    const url = state.failed?.url || guest.url || 'about:blank'
    state.hasAddress ||= !isBlankBrowserUrl(url)
    // Its first, blank document would erase the address it is known by or still opening.
    const held =
      !state.hasAddress &&
      [guest.openingUrl, page.pendingRestoreUrl, state.addressBefore].some(namesPage)
    const sendable = !held && url.length <= MAX_URL_LENGTH
    const savesOpening = namesPage(guest.openingUrl) && guest.openingUrl.length <= MAX_URL_LENGTH
    const reopenAt = savesOpening ? guest.openingUrl : sendable ? url : null
    if (reopenAt) {
      page.inventory = updateBrowserClientPageInventoryCurrentUrl(page.inventory, reopenAt)
    }
    if (!sendable) {
      return null
    }
    // Left out, the server keeps the icon it has: the same site's, read by a guest since replaced.
    const icon =
      guest.icon === undefined && browserNavigationLeavesFaviconOrigin(state.addressBefore, url)
        ? null
        : guest.icon
    const details = redactExtensionClientPageMetadata({
      browserHostClientId: page.inventory.browserHostClientId,
      browserHostGeneration: page.inventory.browserHostGeneration,
      browserPageId: page.inventory.browserPageId,
      pageHostGeneration: page.inventory.pageHostGeneration,
      url,
      title: getBrowserDisplayTitle(state.failed ? '' : guest.title, url),
      loading: guest.loading,
      canGoBack: guest.canGoBack,
      canGoForward: guest.canGoForward,
      ...(icon === undefined ? {} : { faviconUrl: icon })
    })
    return {
      details: { ...details, title: sliceAtCodeUnitLimit(details.title, MAX_TITLE_LENGTH) },
      watched: guest.watched
    }
  }

  private stateOf(page: BrowserClientRetainedPage): PublishState {
    let state = this.states.get(page)
    if (!state) {
      state = {
        delivered: false,
        hasAddress: false,
        addressBefore: page.inventory.currentUrl,
        queued: false,
        inFlight: false,
        changedInFlight: false,
        budget: fullBudget(WATCHED),
        unwatchedBudget: fullBudget(UNWATCHED),
        failures: 0,
        retryAt: 0,
        prompt: false
      }
      this.states.set(page, state)
    }
    return state
  }
}

function namesPage(url: string | null | undefined): url is string {
  return Boolean(url) && !isBlankBrowserUrl(url ?? '')
}

function fullBudget({ burst }: SendRate): SendBudget {
  return { left: burst, refilledAt: performance.now() }
}

/** Takes one send, or returns how long until the next is allowed. */
function takeSend(budget: SendBudget, { burst, refillMs }: SendRate): number {
  const now = performance.now()
  const refills = Math.floor((now - budget.refilledAt) / refillMs)
  if (refills > 0) {
    budget.left = Math.min(burst, budget.left + refills)
    budget.refilledAt += refills * refillMs
  }
  if (budget.left === 0) {
    return Math.max(1, Math.ceil(budget.refilledAt + refillMs - now))
  }
  budget.left -= 1
  return 0
}

function samePageDetails(left: PageDetails, right: PageDetails): boolean {
  return (
    left.url === right.url &&
    left.loading === right.loading &&
    left.title === right.title &&
    left.canGoBack === right.canGoBack &&
    left.canGoForward === right.canGoForward &&
    left.faviconUrl === right.faviconUrl &&
    left.pageHostGeneration === right.pageHostGeneration &&
    left.browserHostGeneration === right.browserHostGeneration &&
    left.browserHostClientId === right.browserHostClientId
  )
}
