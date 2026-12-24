import { validatedGuestFaviconDataUrl } from '../../../../../../shared/browser/browser-favicon-url'

const MAX_UNANSWERED_GUEST_FAVICON_READS = 5

function guestFaviconReadScript(iconUrl: string): string {
  return `new Promise((resolve) => {
  const img = new Image()
  const timer = setTimeout(() => resolve(null), 10000)
  img.onload = () => {
    clearTimeout(timer)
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
  img.onerror = () => {
    clearTimeout(timer)
    resolve(null)
  }
  img.src = ${JSON.stringify(iconUrl)}
})`
}

/** Reads dropped same-origin icons inside the guest; each icon once, failures included. */
export class BrowserGuestFaviconReader {
  private readonly cache = new Map<string, Promise<string | null>>()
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
    let executed: Promise<unknown>
    try {
      executed = this.execute(guestFaviconReadScript(iconUrl))
    } catch (error) {
      executed = Promise.reject(error)
    }
    const answer = executed
      .then((value) => validatedGuestFaviconDataUrl(value))
      .catch(() => null)
      .finally(() => {
        this.unanswered -= 1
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
    reader = new BrowserGuestFaviconReader((script) => webview.executeJavaScript(script))
    readersByGuest.set(webview, reader)
  }
  return reader
}
