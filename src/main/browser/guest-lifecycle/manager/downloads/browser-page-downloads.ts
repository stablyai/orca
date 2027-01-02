import { EventEmitter } from 'node:events'
import { browserDownloadDestinationReservations } from '../../../downloads/browser-download-destination'
import type {
  BrowserDownloadFinishedEvent,
  BrowserDownloadProgressEvent,
  BrowserDownloadRequestedEvent
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import type { BrowserScreencastDownloadResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import type { ActiveDownload } from './browser-active-download'
import type { BrowserPageEvents } from '../../page-activity/browser-page-events'

function downloadRequestedEvent(
  download: ActiveDownload,
  browserPageId: string
): BrowserDownloadRequestedEvent {
  return {
    browserPageId,
    downloadId: download.downloadId,
    origin: download.origin,
    filename: download.filename,
    totalBytes: download.totalBytes,
    mimeType: download.mimeType,
    savePath: download.savePath,
    ...(download.claimLabel ? { claimLabel: download.claimLabel } : {}),
    status: 'downloading'
  }
}

type BrowserPageDownloadsHost = {
  readonly guestIdByPageId: Pick<ReadonlyMap<string, number>, 'has'>
  readonly rendererIdByPageId: Pick<ReadonlyMap<string, number>, 'get'>
  /** A page's renderer outlives it until its last download settles. */
  forgetRenderer: (browserPageId: string) => void
  /** Closes a tab that a link opened only for this download; returns the page it came from. */
  closeDownloadOnlyTab: (browserPageId: string, download: ActiveDownload) => string | null
  emitPageEvent: BrowserPageEvents['emit']
  rendererForPage: (browserPageId: string, owner?: number | null) => Electron.WebContents | null
}

/** Follows each download from its page to its finish, telling the page's renderer and viewers. */
export class BrowserPageDownloads {
  private readonly downloadsById = new Map<string, ActiveDownload>()
  private readonly pendingDownloadIdsByGuestId = new Map<number, string[]>()
  // Keyed by browser page id; heard whether or not a window shows the page.
  private readonly viewers = new EventEmitter().setMaxListeners(0)

  private lastViewerId = 0

  constructor(private readonly host: BrowserPageDownloadsHost) {}

  /** A page's download events, for the devices streaming a page no window here shows. */
  watch(
    browserPageId: string,
    listener: (event: BrowserScreencastDownloadResult) => void,
    resume?: { key: string; finish: (download: BrowserDownloadFinishedEvent) => void }
  ): () => void {
    const viewerId = ++this.lastViewerId
    const forward = (event: BrowserScreencastDownloadResult, through = this.lastViewerId) => {
      if (viewerId <= through) {
        if (resume) {
          const download = this.downloadsById.get(event.download.downloadId)
          if (download && event.type === 'downloadRequested') {
            download.waitingViewers ??= new Map()
            download.waitingViewers.set(resume.key, resume.finish)
          } else {
            download?.waitingViewers?.delete(resume.key)
          }
        }
        listener(event)
      }
    }
    this.viewers.on(browserPageId, forward)
    return () => this.viewers.off(browserPageId, forward)
  }

  track(download: ActiveDownload): void {
    this.downloadsById.set(download.downloadId, download)
  }

  isTracked(download: ActiveDownload): boolean {
    return this.downloadsById.get(download.downloadId) === download
  }

  unfinishedIds(browserTabId: string, closing = false): string[] {
    const downloadIds: string[] = []
    for (const [downloadId, download] of this.downloadsById) {
      if (download.browserTabId === browserTabId && !download.terminalEvent) {
        // A disposer may register a replacement tab before the final save completes.
        if (closing && download.deferredRendererId === undefined) {
          download.lastViewerId = this.lastViewerId
          download.deferredRendererId =
            this.host.rendererIdByPageId.get(browserTabId) ?? download.rendererWebContentsId
        }
        downloadIds.push(downloadId)
      }
    }
    return downloadIds
  }

  private tellViewers(browserPageId: string, event: BrowserScreencastDownloadResult): void {
    const lastViewerId = this.downloadsById.get(event.download.downloadId)?.lastViewerId
    this.viewers.emit(browserPageId, event, lastViewerId)
  }

  bindToTab(downloadId: string, startedInTabId: string): void {
    const download = this.downloadsById.get(downloadId)
    if (!download) {
      return
    }
    const browserTabId = this.host.closeDownloadOnlyTab(startedInTabId, download) ?? startedInTabId
    download.browserTabId = browserTabId
    download.rendererWebContentsId = this.host.rendererIdByPageId.get(browserTabId) ?? null
    this.host.emitPageEvent(browserTabId, {
      kind: 'download',
      filename: download.filename,
      origin: download.origin
    })
    this.tellViewers(browserTabId, {
      type: 'downloadRequested',
      download: downloadRequestedEvent(download, browserTabId)
    })
  }

  /** Holds a download until its guest's page registers. */
  queueForRegistration(guestWebContentsId: number, downloadId: string): void {
    const pending = this.pendingDownloadIdsByGuestId.get(guestWebContentsId) ?? []
    pending.push(downloadId)
    this.pendingDownloadIdsByGuestId.set(guestWebContentsId, pending)
  }

  clearQueued(): void {
    this.pendingDownloadIdsByGuestId.clear()
  }

  flushQueued(browserTabId: string, guestWebContentsId: number): void {
    const pending = this.pendingDownloadIdsByGuestId.get(guestWebContentsId)
    if (!pending?.length) {
      return
    }
    this.pendingDownloadIdsByGuestId.delete(guestWebContentsId)
    for (const downloadId of pending) {
      this.bindToTab(downloadId, browserTabId)
      this.flushSnapshot(downloadId)
    }
  }

  private flushSnapshot(downloadId: string): void {
    const download = this.downloadsById.get(downloadId)
    if (!download) {
      return
    }
    const rendererOwner = download.browserTabId
      ? this.host.rendererIdByPageId.get(download.browserTabId)
      : undefined
    this.sendStarted(downloadId)
    if (download.receivedBytes > 0 || download.transientState) {
      this.sendProgress(download)
    }
    if (download.terminalEvent) {
      this.sendFinished(download.browserTabId, {
        ...download.terminalEvent,
        browserPageId: download.browserTabId ?? undefined
      })
      this.downloadsById.delete(downloadId)
      this.releaseRetiredRenderer(download.browserTabId, rendererOwner)
    }
  }

  sendStarted(downloadId: string): void {
    const download = this.downloadsById.get(downloadId)
    if (!download?.browserTabId) {
      return
    }
    if (download.startedSent) {
      return
    }
    const renderer = this.host.rendererForPage(download.browserTabId, download.deferredRendererId)
    if (!renderer) {
      return
    }
    renderer.send(
      'browser:download-requested',
      downloadRequestedEvent(download, download.browserTabId)
    )
    download.startedSent = true
  }

  sendProgress(download: ActiveDownload): void {
    if (!download.browserTabId) {
      return
    }
    this.host
      .rendererForPage(download.browserTabId, download.deferredRendererId)
      ?.send('browser:download-progress', {
        browserPageId: download.browserTabId,
        downloadId: download.downloadId,
        receivedBytes: download.receivedBytes,
        totalBytes: download.totalBytes,
        state: download.transientState
      } satisfies BrowserDownloadProgressEvent)
  }

  private sendFinished(browserTabId: string | null, payload: BrowserDownloadFinishedEvent): void {
    if (!browserTabId) {
      return
    }
    this.tellViewers(browserTabId, { type: 'downloadFinished', download: payload })
    // Only viewers missing the finish remain. A closed page must never replay to its replacement.
    const download = this.downloadsById.get(payload.downloadId)
    if (download?.waitingViewers && download.lastViewerId === undefined) {
      for (const finish of download.waitingViewers.values()) {
        finish(payload)
      }
    }
    const owner = download?.deferredRendererId
    this.host.rendererForPage(browserTabId, owner)?.send('browser:download-finished', payload)
  }

  cancelForRenderer(args: { downloadId: string; senderWebContentsId: number }): boolean {
    const download = this.downloadsById.get(args.downloadId)
    if (!download || download.rendererWebContentsId !== args.senderWebContentsId) {
      return false
    }
    this.cancel(args.downloadId, 'Canceled.')
    return !download.claimCommitting && !download.clientRoute?.confirming
  }

  cancel(downloadId: string, reason: string, status: 'canceled' | 'failed' = 'canceled'): void {
    const download = this.downloadsById.get(downloadId)
    if (!download || download.claimCommitting) {
      return
    }
    // Only the host can confirm the outcome of a final write already in progress.
    if (download.clientRoute?.confirming) {
      void download.clientRoute.abort().catch(() => undefined)
      return
    }
    const rendererOwner = download.browserTabId
      ? this.host.rendererIdByPageId.get(download.browserTabId)
      : undefined

    if (download.cleanup) {
      download.cleanup()
      download.cleanup = null
    }
    const shouldSendFinish = !download.terminalEvent

    try {
      download.item.cancel()
    } catch {
      // The item may already be finalized.
    }

    if (shouldSendFinish) {
      this.finish(downloadId, status, reason || null)
      return
    }

    this.downloadsById.delete(downloadId)
    this.releaseRetiredRenderer(download.browserTabId, rendererOwner)
  }

  finish(
    downloadId: string,
    status: BrowserDownloadFinishedEvent['status'],
    error: string | null
  ): void {
    const download = this.downloadsById.get(downloadId)
    if (!download || download.terminalEvent) {
      return
    }
    const rendererOwner = download.browserTabId
      ? this.host.rendererIdByPageId.get(download.browserTabId)
      : undefined

    if (download.cleanup) {
      download.cleanup()
      download.cleanup = null
    }
    browserDownloadDestinationReservations.release(download.reservationKey)
    download.reservationKey = null
    if (download.clientRoute) {
      // Cancellation may finish before the relay; remove staged bytes too.
      void download.clientRoute.abort().catch(() => undefined)
      download.clientRoute = null
    }
    const event: BrowserDownloadFinishedEvent = {
      browserPageId: download.browserTabId ?? undefined,
      downloadId: download.downloadId,
      status,
      savePath: download.savePath || null,
      ...(download.remoteDestination ? { remoteDestination: download.remoteDestination } : {}),
      ...(download.claimLabel ? { claimLabel: download.claimLabel } : {}),
      error
    }
    download.terminalEvent = event
    download.onFinished?.(event)
    if (download.browserTabId) {
      try {
        this.sendStarted(downloadId)
        this.sendFinished(download.browserTabId, event)
      } finally {
        this.downloadsById.delete(downloadId)
        this.releaseRetiredRenderer(download.browserTabId, rendererOwner)
      }
    } else if (!this.pendingDownloadIdsByGuestId.has(download.guestWebContentsId)) {
      this.downloadsById.delete(downloadId)
    }
  }

  private releaseRetiredRenderer(
    browserTabId: string | null,
    rendererOwner: number | undefined
  ): void {
    if (
      !browserTabId ||
      this.host.guestIdByPageId.has(browserTabId) ||
      this.host.rendererIdByPageId.get(browserTabId) !== rendererOwner
    ) {
      return
    }
    for (const download of this.downloadsById.values()) {
      if (download.browserTabId === browserTabId) {
        return
      }
    }
    this.host.forgetRenderer(browserTabId)
  }

  cancelAll(reason: string): void {
    for (const downloadId of this.downloadsById.keys()) {
      this.cancel(downloadId, reason)
    }
  }

  cancelQueued(guestWebContentsId: number): void {
    const pending = this.pendingDownloadIdsByGuestId.get(guestWebContentsId)
    this.pendingDownloadIdsByGuestId.delete(guestWebContentsId)
    if (!pending?.length) {
      return
    }
    for (const downloadId of pending) {
      const download = this.downloadsById.get(downloadId)
      if (!download) {
        continue
      }
      if (download.terminalEvent) {
        this.downloadsById.delete(downloadId)
        continue
      }
      this.cancel(downloadId, 'Browser page closed before download could be shown.')
      const afterCancel = this.downloadsById.get(downloadId)
      if (afterCancel?.terminalEvent && !afterCancel.browserTabId) {
        this.downloadsById.delete(downloadId)
      }
    }
  }
}
