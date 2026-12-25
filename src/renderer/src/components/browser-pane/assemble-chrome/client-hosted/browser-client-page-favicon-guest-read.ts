import { validatedGuestFaviconDataUrl } from '../../../../../../shared/browser/browser-favicon-url'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'

const MAX_UNANSWERED_GUEST_FAVICON_READS = 5
const MAX_CACHED_GUEST_FAVICONS = 32
const GUEST_FAVICON_READ_TIMEOUT_MS = 10_000
const INLINE_FAVICON_READ_INTERVAL_MS = 250

// Electron runs a script queued during a load in the next document, whose Promise may be hooked: check the origin first.
function guestFaviconReadScript(iconUrl: string, documentUrl: string): string {
  return `location.origin !== ${JSON.stringify(new URL(documentUrl).origin)} ? null : new Promise((resolve) => {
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

/** Reads dropped same-origin or inline icons inside the page that reported them; each icon once per document, unless the read failed. */
export class BrowserGuestFaviconReader {
  private readonly icons = new BoundedMap<string, string>({ maxEntries: MAX_CACHED_GUEST_FAVICONS })
  private readonly unanswered = new Map<string, Promise<string | null>>()
  private nextInline: {
    iconUrl: string
    documentUrl: string
    resolve: (icon: string | null | Promise<string | null>) => void
  } | null = null
  private inlinePause: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly execute: (script: string) => Promise<unknown>) {}

  read(iconUrl: string, documentUrl: string): Promise<string | null> {
    return iconUrl.startsWith('data:')
      ? this.readInline(iconUrl, documentUrl)
      : this.readNow(iconUrl, documentUrl)
  }

  // A page can redraw an inline icon every frame, so reads are spaced and only the newest icon waits.
  private readInline(iconUrl: string, documentUrl: string): Promise<string | null> {
    this.nextInline?.resolve(null)
    return new Promise((resolve) => {
      this.nextInline = { iconUrl, documentUrl, resolve }
      if (!this.inlinePause) {
        this.readNextInline()
      }
    })
  }

  private readNextInline(): void {
    const next = this.nextInline
    this.nextInline = null
    this.inlinePause =
      next && setTimeout(() => this.readNextInline(), INLINE_FAVICON_READ_INTERVAL_MS)
    next?.resolve(this.readNow(next.iconUrl, next.documentUrl))
  }

  private readNow(iconUrl: string, documentUrl: string): Promise<string | null> {
    const icon = this.icons.get(iconUrl)
    if (icon) {
      return Promise.resolve(icon)
    }
    const pending = this.unanswered.get(iconUrl)
    if (pending) {
      return pending
    }
    if (this.unanswered.size >= MAX_UNANSWERED_GUEST_FAVICON_READS) {
      return Promise.resolve(null)
    }
    // Timed here, not in the page: a navigation can discard the script and its timers unanswered.
    const answer: Promise<string | null> = withTimeout(
      this.execute(guestFaviconReadScript(iconUrl, documentUrl)).then(validatedGuestFaviconDataUrl),
      GUEST_FAVICON_READ_TIMEOUT_MS,
      null
    ).then((settled) => {
      // A forgotten read may settle after a newer read of the same icon took its place.
      if (this.unanswered.get(iconUrl) === answer) {
        this.unanswered.delete(iconUrl)
        // Only icons are kept, so a dev server that was briefly down is read again on the next finished load.
        // An inline icon is its own long address; remembering each badge or animation frame would add up.
        if (settled && !iconUrl.startsWith('data:')) {
          this.icons.set(iconUrl, settled)
        }
      }
      return settled
    })
    this.unanswered.set(iconUrl, answer)
    return answer
  }

  /** Its unanswered reads may never settle, and the next document may serve another icon at the same URL. */
  forgetDocument(): void {
    // Only saves a useless read: the script's own origin check keeps the icon from the next site.
    this.nextInline = null
    this.icons.clear()
    this.unanswered.clear()
  }
}

// The retained guest outlives its pane, so its read cache must too.
const readersByGuest = new WeakMap<Electron.WebviewTag, BrowserGuestFaviconReader>()

export function browserGuestFaviconReaderFor(
  webview: Electron.WebviewTag
): BrowserGuestFaviconReader {
  const existing = readersByGuest.get(webview)
  if (existing) {
    return existing
  }
  const reader = new BrowserGuestFaviconReader(async (script) => webview.executeJavaScript(script))
  webview.addEventListener('did-navigate', () => reader.forgetDocument())
  readersByGuest.set(webview, reader)
  return reader
}
