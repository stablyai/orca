import { app, type DownloadItem, type Event, type WebContents } from 'electron'
import { basename, extname, join } from 'node:path'
import { IMAGE_FILE_NAME_EXTENSION } from '../../../shared/file-content/image-file-signature'

// Why long: will-download waits for the response headers of a slow server.
const WILL_DOWNLOAD_TIMEOUT_MS = 60_000
// How long a start that timed out still cancels its late item; a start with no item can't hold listeners forever.
const LATE_ITEM_CANCEL_MS = 10 * 60_000
// Callers still waiting for an item, per window and URL; a late item goes to them before it is cancelled.
const waitingCallers = new Map<string, number>()
// Why: two downloads of one URL both match its first item; each item settles one caller.
const claimedItems = new WeakSet<DownloadItem>()

export function httpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null
  } catch {
    return null
  }
}

// Why the chain: getURL is the URL after redirects; the caller matches the one it requested.
function requestedUrl(item: DownloadItem): string {
  return item.getURLChain()[0] ?? item.getURL()
}

/** The caller's name as one path segment, ending in the server's extension unless it has an image one. */
function saveDialogName(suggested: string, item: DownloadItem): string | null {
  const name = basename(suggested.replace(/[/\\:*?"<>|]+/g, '-')).trim()
  if (!name || name === '.' || name === '..') {
    return null
  }
  // A title like `Shot 2026.11.25` has a dot but no extension, so only an image one is kept,
  // and only when the server's name doesn't give the bytes another image type.
  const extension = extname(item.getFilename())
  const own = imageExtension(name)
  if (own) {
    const served = imageExtension(item.getFilename())
    return !served || served === own
      ? name
      : `${name.replace(IMAGE_FILE_NAME_EXTENSION, '')}${extension}`
  }
  return name.toLowerCase().endsWith(extension.toLowerCase()) ? name : `${name}${extension}`
}

function imageExtension(name: string): string | undefined {
  return IMAGE_FILE_NAME_EXTENSION.exec(name)?.[1]
    .toLowerCase()
    .replace('jpeg', 'jpg')
    .replace('tiff', 'tif')
}

// Why octet-stream and empty: servers often send images untyped; only a named non-image type is refused.
function isImageResponse(mimeType: string): boolean {
  const type = mimeType.split(';')[0].trim().toLowerCase()
  return !type || type.startsWith('image/') || type === 'application/octet-stream'
}

function countWaiting(key: string, delta: number): void {
  const count = (waitingCallers.get(key) ?? 0) + delta
  if (count > 0) {
    waitingCallers.set(key, count)
  } else {
    waitingCallers.delete(key)
  }
}

/** Settles with the item's end: a cancelled save resolves, an interruption cancels it and rejects. */
function settleWithItem(
  item: DownloadItem,
  resolve: () => void,
  reject: (error: Error) => void
): void {
  const interrupted = (): void => {
    item.off('updated', onUpdated)
    reject(new Error('The download was interrupted'))
  }
  // Why: a resumable interruption only emits updated; nothing would resume it, so end it.
  const onUpdated = (_event: Event, state: string): void => {
    if (state === 'interrupted') {
      interrupted()
      item.cancel()
    }
  }
  item.on('updated', onUpdated)
  item.once('done', (_done, state) => {
    if (state === 'interrupted') {
      interrupted()
    } else {
      item.off('updated', onUpdated)
      resolve()
    }
  })
}

/**
 * Downloads an http(s) URL through Electron, which reads it without the renderer's CORS rules, and
 * settles when it ends: a cancelled save resolves, an interrupted transfer rejects.
 */
export async function downloadUrlThroughElectron(
  sender: WebContents,
  rawUrl: string,
  suggestedName: unknown
): Promise<void> {
  const url = httpUrl(rawUrl)
  if (!url) {
    return
  }
  const { session } = sender
  const key = `${sender.id} ${url}`
  await new Promise<void>((resolve, reject) => {
    let waiting = true
    const stopWaiting = (): void => {
      if (waiting) {
        waiting = false
        countWaiting(key, -1)
      }
    }
    const detach = (): void => {
      stopWaiting()
      clearTimeout(timer)
      session.off('will-download', onWillDownload)
      sender.off('destroyed', onDestroyed)
    }
    const onDestroyed = (): void => {
      detach()
      reject(new Error('The window closed before the download started'))
    }
    // Why: downloadURL has no cancel handle and no deadline; after the timeout, keep listening a while
    // for its late item and cancel it, so no save dialog follows the error.
    let timer = setTimeout(() => {
      stopWaiting()
      reject(new Error('The download did not start'))
      timer = setTimeout(detach, LATE_ITEM_CANCEL_MS)
    }, WILL_DOWNLOAD_TIMEOUT_MS)
    function onWillDownload(event: Event, item: DownloadItem, contents: WebContents): void {
      if (contents !== sender || requestedUrl(item) !== url || claimedItems.has(item)) {
        return
      }
      if (!waiting) {
        // Same window and URL: a caller still waiting takes it; its own item comes back here.
        if (waitingCallers.has(key)) {
          return
        }
        claimedItems.add(item)
        detach()
        event.preventDefault()
        return
      }
      claimedItems.add(item)
      detach()
      // An item that fails before its response starts may never emit done.
      if (item.getState() === 'interrupted') {
        reject(new Error('The download was interrupted'))
        return
      }
      // A URL that now answers with a page (a login, an error) must not be saved as the image.
      if (!isImageResponse(item.getMimeType())) {
        item.cancel()
        reject(new Error('The server did not return an image'))
        return
      }
      const name = typeof suggestedName === 'string' ? saveDialogName(suggestedName, item) : null
      if (name) {
        item.setSaveDialogOptions({ defaultPath: join(app.getPath('downloads'), name) })
      }
      settleWithItem(item, resolve, reject)
    }
    countWaiting(key, 1)
    session.on('will-download', onWillDownload)
    sender.once('destroyed', onDestroyed)
    sender.downloadURL(url)
  })
}
