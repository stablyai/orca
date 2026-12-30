import type { BrowserScreencastDownloadResult } from '#shared/browser/runtime/runtime-browser-contracts'
import { prepareBrowserDownloadCopy } from '../../../browser/guest-lifecycle/manager/downloads/browser-download-copy-offers'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'

type DownloadListener = (event: BrowserScreencastDownloadResult) => void
type FinishedDownload = Extract<BrowserScreencastDownloadResult, { type: 'downloadFinished' }>
type BufferedDownload = {
  event: FinishedDownload
  offer: (() => string) | null
  expiresAt: number
}

const DOWNLOAD_RESULT_TTL_MS = 2 * 60_000
const MAX_TRACKED_DOWNLOADS = 32
const MAX_DETACHED_WATCHES = 64
const watches = new Map<string, ScreencastDownloadWatch>()
const detached = new Set<ScreencastDownloadWatch>()

/** Hold the results of downloads the viewer saw start while its video stream is closed. */
export function watchScreencastDownloadsWithCopies(
  page: { browserPageId: string; guestWebContentsId: number },
  pairedDeviceId: string,
  isBotShare: boolean,
  emit: DownloadListener
): () => void {
  const key = JSON.stringify([
    page.browserPageId,
    page.guestWebContentsId,
    pairedDeviceId,
    isBotShare
  ])
  let watch = watches.get(key)
  if (!watch) {
    watch = new ScreencastDownloadWatch(page.browserPageId, pairedDeviceId, () =>
      watches.delete(key)
    )
    watches.set(key, watch)
  }
  return watch.attach(emit)
}

class ScreencastDownloadWatch {
  private readonly pending = new Set<string>()
  private readonly buffered: BufferedDownload[] = []
  private emit: DownloadListener | null = null
  private expiry: NodeJS.Timeout | undefined
  private stopWatching: (() => void) | null

  constructor(
    browserPageId: string,
    private readonly pairedDeviceId: string,
    private readonly forget: () => void
  ) {
    this.stopWatching = browserManager.downloads.watch(browserPageId, (event) =>
      this.receive(event)
    )
  }

  attach(emit: DownloadListener): () => void {
    clearTimeout(this.expiry)
    detached.delete(this)
    const listener: DownloadListener = (event) => emit(event)
    this.emit = listener
    const now = Date.now()
    for (const result of this.buffered.splice(0)) {
      if (result.expiresAt > now) {
        this.deliver(result.event, result.offer)
      }
    }
    return () => {
      if (this.emit !== listener) {
        return
      }
      this.emit = null
      detached.add(this)
      if (detached.size > MAX_DETACHED_WATCHES) {
        detached.values().next().value?.dispose()
      }
      this.retireWhenIdle()
    }
  }

  private receive(event: BrowserScreencastDownloadResult): void {
    const { downloadId } = event.download
    if (event.type === 'downloadRequested') {
      if (this.emit) {
        this.remember(downloadId)
        this.emit(event)
      }
      return
    }
    if (!this.emit && !this.pending.has(downloadId)) {
      return
    }

    const { status, savePath, remoteDestination, claimLabel } = event.download
    if (status === 'completed' && savePath && !remoteDestination && !claimLabel) {
      // Keep it pending while stat is in flight, in case the viewer switches tabs meanwhile.
      this.remember(downloadId)
      void prepareBrowserDownloadCopy(this.pairedDeviceId, savePath).then((offer) =>
        this.finish(event, offer)
      )
    } else {
      this.finish(event, null)
    }
  }

  private remember(downloadId: string): void {
    this.pending.add(downloadId)
    if (this.pending.size > MAX_TRACKED_DOWNLOADS) {
      const oldest = this.pending.values().next().value
      if (oldest !== undefined) {
        this.pending.delete(oldest)
      }
    }
  }

  private finish(event: FinishedDownload, offer: (() => string) | null): void {
    if (!this.stopWatching) {
      return
    }
    this.pending.delete(event.download.downloadId)
    if (this.emit) {
      this.deliver(event, offer)
      return
    }

    this.buffered.push({ event, offer, expiresAt: Date.now() + DOWNLOAD_RESULT_TTL_MS })
    if (this.buffered.length > MAX_TRACKED_DOWNLOADS) {
      this.buffered.shift()
    }
    this.retireWhenIdle()
  }

  private deliver(event: FinishedDownload, offer: (() => string) | null): void {
    this.emit?.(offer ? { ...event, copyId: offer() } : event)
  }

  private retireWhenIdle(): void {
    if (this.pending.size > 0) {
      return
    }
    if (this.buffered.length === 0) {
      this.dispose()
      return
    }
    clearTimeout(this.expiry)
    this.expiry = setTimeout(() => this.dispose(), DOWNLOAD_RESULT_TTL_MS).unref()
  }

  private dispose(): void {
    if (!this.stopWatching) {
      return
    }
    clearTimeout(this.expiry)
    this.stopWatching()
    this.stopWatching = null
    this.pending.clear()
    this.buffered.length = 0
    detached.delete(this)
    this.forget()
  }
}
