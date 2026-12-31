import { setTimeout as delay } from 'node:timers/promises'

// A picture or script that never arrives keeps a page loading for good, though all of its text is there.
// Commands give the rest this long, as Back and Forward do, and then use the page as it is.
const REST_OF_PAGE_WAIT_MS = 5_000
const LOOK_EVERY_MS = 100

type GuestDocument = { completedAt?: number }

const documents = new WeakMap<Electron.WebContents, GuestDocument>()

/** The document that the guest shows, as an identity to compare with after a navigation. */
export function currentBrowserDocument(guest: Electron.WebContents): GuestDocument | undefined {
  return documents.get(guest)
}

/** Notes when the document that the guest shows is complete while its page still loads. */
export function trackBrowserGuestDocument(guest: Electron.WebContents): () => void {
  const replaced = (): void => void documents.set(guest, {})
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
  guest.on('did-navigate', replaced)
  guest.on('dom-ready', completed)
  guest.on('did-finish-load', loaded)
  guest.on('did-stop-loading', loaded)
  return () => {
    guest.off('did-navigate', replaced)
    guest.off('dom-ready', completed)
    guest.off('did-finish-load', loaded)
    guest.off('did-stop-loading', loaded)
  }
}

// A next page that is asked for counts first. One that turns into a download ends without an event.
function hasUsableDocument(guest: Electron.WebContents, outgoing?: GuestDocument): boolean {
  const document = documents.get(guest)
  return (
    document?.completedAt !== undefined &&
    document !== outgoing &&
    Date.now() - document.completedAt >= REST_OF_PAGE_WAIT_MS &&
    !guest.isDestroyed() &&
    !guest.isWaitingForResponse()
  )
}

/** Whether commands can use the page although it still loads. */
export async function isBrowserDocumentUsable(
  guest: Electron.WebContents,
  outgoing?: GuestDocument
): Promise<boolean> {
  if (!hasUsableDocument(guest, outgoing)) {
    return false
  }
  // Between the answer to a request and its page, the old page is still shown and nothing is awaited.
  await delay(LOOK_EVERY_MS)
  return hasUsableDocument(guest, outgoing)
}

/**
 * Waits for `load`, but not for the rest of a page that commands can use without it.
 * `outgoing` is the document that `load` replaces, which never counts as that page.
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
    } while (loading && !(await isBrowserDocumentUsable(guest, outgoing)))
  }
  try {
    return await Promise.race([load, usable()])
  } finally {
    loading = false
  }
}
