import { setTimeout as delay } from 'node:timers/promises'
import { BrowserError } from '../browser-error'
import { getBrowserHttpAuthPrompt } from './prompts/browser-http-auth-credentials'

// A picture or script that never arrives keeps a page loading for good, though all of its text is there.
// Commands give the rest this long, as Back and Forward do, and then use the page as it is.
const REST_OF_PAGE_WAIT_MS = 5_000
const LOOK_EVERY_MS = 100

type GuestDocument = { completedAt?: number; leaving?: boolean }

const documents = new WeakMap<Electron.WebContents, GuestDocument>()

/** The document that the guest shows, as an identity to compare with after a navigation. */
export function currentBrowserDocument(guest: Electron.WebContents): GuestDocument | undefined {
  return documents.get(guest)
}

/** The navigation that was leaving the shown document ended without a new one. */
export function keepBrowserDocument(guest: Electron.WebContents): void {
  delete documents.get(guest)?.leaving
}

/** Notes when the document that the guest shows is complete while its page still loads. */
export function trackBrowserGuestDocument(guest: Electron.WebContents): () => void {
  const replaced = (): void => void documents.set(guest, {})
  const left = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean): void => {
    const document = documents.get(guest)
    if (document && isMainFrame && !isInPlace) {
      document.leaving = true
    }
  }
  const completed = (): void => {
    const document = documents.get(guest)
    if (document) {
      document.completedAt = Date.now()
    }
  }
  // Once a page has loaded, only a next page can still be loading, and that one must be waited for.
  const loaded = (): void => {
    delete documents.get(guest)?.completedAt
  }
  guest.on('did-start-navigation', left)
  guest.on('did-navigate', replaced)
  guest.on('dom-ready', completed)
  guest.on('did-finish-load', loaded)
  guest.on('did-stop-loading', loaded)
  return () => {
    guest.off('did-start-navigation', left)
    guest.off('did-navigate', replaced)
    guest.off('dom-ready', completed)
    guest.off('did-finish-load', loaded)
    guest.off('did-stop-loading', loaded)
  }
}

/** Whether commands can use the page although it still loads. A next page that is asked for counts first. */
export function isBrowserDocumentUsable(
  guest: Electron.WebContents,
  outgoing?: GuestDocument
): boolean {
  const document = documents.get(guest)
  return (
    document?.completedAt !== undefined &&
    !document.leaving &&
    document !== outgoing &&
    Date.now() - document.completedAt >= REST_OF_PAGE_WAIT_MS &&
    !guest.isDestroyed() &&
    !guest.isWaitingForResponse()
  )
}

/** A page behind a sign-in prompt stays away until somebody answers it. */
function assertNotAskedToSignIn(guest: Electron.WebContents): void {
  const prompt = guest.isDestroyed() ? null : getBrowserHttpAuthPrompt(guest.id)
  // An embedded page that asks does not hold up the page around it.
  if (prompt && guest.isWaitingForResponse()) {
    const refused = prompt.retry ? ' It did not accept the last ones.' : ''
    throw new BrowserError(
      'browser_sign_in_needed',
      `${prompt.origin} asks for a user name and password before it shows the page.${refused} Answer with \`orca browser set credentials --user <user> --pass <pass>\`, or let the user sign in in this tab.`
    )
  }
}

/**
 * Waits for `load`, but not for the rest of a page that commands can use without it.
 * `outgoing` is the document that `load` replaces, which never counts as that page.
 * Rejects when the site asks for a user name and password first.
 */
export async function untilLoadedOrUsable<T>(
  guest: Electron.WebContents,
  load: Promise<T>,
  outgoing?: GuestDocument
): Promise<T | undefined> {
  let loading = true
  const usable = async (): Promise<undefined> => {
    do {
      await delay(LOOK_EVERY_MS)
      assertNotAskedToSignIn(guest)
    } while (loading && !isBrowserDocumentUsable(guest, outgoing))
  }
  try {
    return await Promise.race([load, usable()])
  } finally {
    loading = false
  }
}
