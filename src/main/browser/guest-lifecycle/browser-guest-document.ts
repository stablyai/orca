import { setTimeout as delay } from 'node:timers/promises'

// A picture or script that never arrives keeps a page loading for good, though all of its text is there.
// Commands give the rest this long, as Back and Forward do, and then use the page as it is.
const REST_OF_PAGE_WAIT_MS = 5_000
const LOOK_EVERY_MS = 100

const completedAt = new WeakMap<Electron.WebContents, number>()

/** Notes when the document that the guest shows is complete, whatever its page still loads. */
export function trackBrowserGuestDocument(guest: Electron.WebContents): () => void {
  const replaced = (): void => void completedAt.delete(guest)
  const completed = (): void => void completedAt.set(guest, Date.now())
  guest.on('did-navigate', replaced)
  guest.on('dom-ready', completed)
  return () => {
    guest.off('did-navigate', replaced)
    guest.off('dom-ready', completed)
  }
}

// A next page that is asked for counts first. One that turns into a download ends without an event.
function hasUsableDocument(guest: Electron.WebContents): boolean {
  const completed = completedAt.get(guest)
  return (
    completed !== undefined &&
    Date.now() - completed >= REST_OF_PAGE_WAIT_MS &&
    !guest.isDestroyed() &&
    !guest.isWaitingForResponse()
  )
}

/** Whether commands can use the page although it still loads. */
export async function isBrowserDocumentUsable(guest: Electron.WebContents): Promise<boolean> {
  if (!hasUsableDocument(guest)) {
    return false
  }
  // Between the answer to a request and its page, the old page is still shown and nothing is awaited.
  await delay(LOOK_EVERY_MS)
  return hasUsableDocument(guest)
}

/** Waits for `load`, but not for the rest of a page that commands can use without it. */
export async function untilLoadedOrUsable<T>(
  guest: Electron.WebContents,
  load: Promise<T>
): Promise<T | undefined> {
  let loading = true
  const usable = async (): Promise<undefined> => {
    do {
      await delay(LOOK_EVERY_MS)
    } while (loading && !(await isBrowserDocumentUsable(guest)))
  }
  try {
    return await Promise.race([load, usable()])
  } finally {
    loading = false
  }
}
