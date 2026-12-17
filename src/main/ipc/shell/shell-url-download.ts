import { app, type DownloadItem, type Event, type WebContents } from 'electron'
import { basename, extname, join } from 'node:path'

// Why long: will-download waits for the response headers of a slow server.
const WILL_DOWNLOAD_TIMEOUT_MS = 60_000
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

/** The caller's name as one path segment, keeping the server's extension when it has none. */
function saveDialogName(suggested: string, item: DownloadItem): string | null {
  const name = basename(suggested.replace(/[/\\:*?"<>|]+/g, '-')).trim()
  if (!name || name === '.' || name === '..') {
    return null
  }
  return /\.[a-z0-9]{1,5}$/i.test(name) ? name : `${name}${extname(item.getFilename())}`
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
  await new Promise<void>((resolve, reject) => {
    const stop = (error: Error | null): void => {
      clearTimeout(timer)
      session.off('will-download', onWillDownload)
      sender.off('destroyed', onDestroyed)
      if (error) {
        reject(error)
      }
    }
    const onDestroyed = (): void => stop(new Error('The window closed before the download started'))
    const timer = setTimeout(
      () => stop(new Error('The download did not start')),
      WILL_DOWNLOAD_TIMEOUT_MS
    )
    function onWillDownload(_event: Event, item: DownloadItem, contents: WebContents): void {
      if (contents !== sender || requestedUrl(item) !== url || claimedItems.has(item)) {
        return
      }
      claimedItems.add(item)
      stop(null)
      // An item that fails before its response starts may never emit done.
      if (item.getState() === 'interrupted') {
        reject(new Error('The download was interrupted'))
        return
      }
      const name = typeof suggestedName === 'string' ? saveDialogName(suggestedName, item) : null
      if (name) {
        item.setSaveDialogOptions({ defaultPath: join(app.getPath('downloads'), name) })
      }
      item.once('done', (_done, state) => {
        if (state === 'interrupted') {
          reject(new Error('The download was interrupted'))
        } else {
          resolve()
        }
      })
    }
    session.on('will-download', onWillDownload)
    sender.once('destroyed', onDestroyed)
    sender.downloadURL(url)
  })
}
