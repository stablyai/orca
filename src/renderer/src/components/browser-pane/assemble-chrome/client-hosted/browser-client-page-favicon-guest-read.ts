import { validatedGuestFaviconDataUrl } from '../../../../../../shared/browser/browser-favicon-url'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'

const MAX_UNANSWERED_GUEST_FAVICON_READS = 5
const MAX_CACHED_GUEST_FAVICONS = 32
const GUEST_FAVICON_READ_TIMEOUT_MS = 10_000

function guestFaviconReadScript(iconUrl: string): string {
  return `new Promise((resolve) => {
  const img = new Image()
  img.onload = () => {
    try {
      const naturalWidth = img.naturalWidth || 32
      const naturalHeight = img.naturalHeight || 32
      for (const limit of [32, 16]) {
        const scale = Math.min(1, limit / Math.max(naturalWidth, naturalHeight))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(naturalHeight * scale))
        const context = canvas.getContext('2d')
        if (!context) break
        context.drawImage(img, 0, 0, canvas.width, canvas.height)
        const dataUrl = canvas.toDataURL('image/png')
        if (dataUrl.length <= 2048) {
          resolve(dataUrl)
          return
        }
      }
      resolve(null)
    } catch {
      resolve(null)
    }
  }
  img.onerror = () => resolve(null)
  img.src = ${JSON.stringify(iconUrl)}
})`
}

/** Reads dropped same-origin icons inside the guest; each icon once, unless the read failed. */
export class BrowserGuestFaviconReader {
  private readonly cache = new BoundedMap<string, Promise<string | null>>({
    maxEntries: MAX_CACHED_GUEST_FAVICONS
  })
  private unanswered = 0

  constructor(private readonly execute: (script: string) => Promise<unknown>) {}

  read(iconUrl: string): Promise<string | null> {
    const cached = this.cache.get(iconUrl)
    if (cached) {
      return cached
    }
    if (this.unanswered >= MAX_UNANSWERED_GUEST_FAVICON_READS) {
      return Promise.resolve(null)
    }
    this.unanswered += 1
    // Timed here, not in the page: a navigation can discard the script and its timers unanswered.
    const answer = withTimeout(
      this.execute(guestFaviconReadScript(iconUrl)).then(validatedGuestFaviconDataUrl),
      GUEST_FAVICON_READ_TIMEOUT_MS,
      null
    ).then((icon) => {
      this.unanswered -= 1
      // A dev server that was briefly down gets another read on the next icon event.
      if (!icon) {
        this.cache.delete(iconUrl)
      }
      return icon
    })
    this.cache.set(iconUrl, answer)
    return answer
  }
}

// The retained guest outlives its pane, so its read cache must too.
const readersByGuest = new WeakMap<Electron.WebviewTag, BrowserGuestFaviconReader>()

export function browserGuestFaviconReaderFor(
  webview: Electron.WebviewTag
): BrowserGuestFaviconReader {
  let reader = readersByGuest.get(webview)
  if (!reader) {
    reader = new BrowserGuestFaviconReader(async (script) => webview.executeJavaScript(script))
    readersByGuest.set(webview, reader)
  }
  return reader
}
