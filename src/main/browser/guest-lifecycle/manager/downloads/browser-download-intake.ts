import { randomUUID } from 'node:crypto'
import { webContents } from 'electron'
import path from 'node:path'
import { browserDownloadDestinationReservations } from '../../../downloads/browser-download-destination'
import {
  routeBrowserClientDownload,
  takeClaimedBrowserDownloadRoute
} from '../../../client-hosts/file-transfers/browser-client-download-routing'
import { safeOrigin } from '../../browser-event-origin'
import type { ActiveDownload, BrowserDownloadDoneState } from './browser-active-download'
import type { BrowserDownloadFinishedEvent } from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import type { PopupOwnerContext } from '../../popups/browser-popup-ownership'
import { confirmStandingDownload, type BrowserDownloadClaims } from './browser-download-claims'
import {
  settleClientHostedDownload,
  stopOversizedRemoteDownload
} from './browser-client-hosted-download'
import type { BrowserPageDownloads } from './browser-page-downloads'

type BrowserDownloadIntakeHost = {
  readonly guestIdByPageId: Pick<ReadonlyMap<string, number>, 'get'>
  popupOwnerContext: (guestWebContentsId: number) => PopupOwnerContext | null
}

/** Decides where a starting download is saved and whose it is: an agent's, an extension's or the page's. */
export class BrowserDownloadIntake {
  private unownedOwnerResolver: ((webContentsId: number) => string | null) | null = null
  private readonly requestedFilenames = new WeakMap<Electron.DownloadItem, string>()
  private readonly requestedSavePaths = new WeakMap<Electron.DownloadItem, string>()

  constructor(
    private readonly host: BrowserDownloadIntakeHost,
    private readonly claims: Pick<
      BrowserDownloadClaims,
      'isExtensionDownload' | 'pendingOn' | 'standingFor' | 'take'
    >,
    private readonly downloads: Pick<
      BrowserPageDownloads,
      | 'bindToTab'
      | 'cancel'
      | 'finish'
      | 'isTracked'
      | 'queueForRegistration'
      | 'sendProgress'
      | 'sendStarted'
      | 'track'
    >
  ) {}

  /**
   * Extension pages and workers are never registered as tabs, so their downloads would wait
   * forever for a registration; the resolver names the page that owns them instead.
   */
  setUnownedOwnerResolver(resolver: (webContentsId: number) => string | null): void {
    this.unownedOwnerResolver = resolver
  }

  /** chrome.downloads `filename`: names the item before its destination is reserved. */
  requestFilename(item: Electron.DownloadItem, filename: string): void {
    this.requestedFilenames.set(item, filename)
  }

  /** chrome.downloads `saveAs`: the path the user chose in the save dialog, used as is. */
  requestSavePath(item: Electron.DownloadItem, savePath: string): void {
    this.requestedSavePaths.set(item, savePath)
  }

  handleWillDownload(args: { guestWebContentsId: number; item: Electron.DownloadItem }): void {
    const { guestWebContentsId, item } = args
    const downloadId = randomUUID()
    const requestedFilename = (() => {
      try {
        return this.requestedFilenames.get(item) || item.getFilename() || 'download'
      } catch {
        return 'download'
      }
    })()
    const totalBytes = (() => {
      try {
        const total = item.getTotalBytes()
        return total > 0 ? total : null
      } catch {
        return null
      }
    })()
    const mimeType = (() => {
      try {
        const mime = item.getMimeType()
        return mime || null
      } catch {
        return null
      }
    })()
    const origin = (() => {
      try {
        return safeOrigin(item.getURL())
      } catch {
        return 'unknown'
      }
    })()

    // Stage client-hosted downloads for the remote workspace; popups use their opener.
    const ownerContext = this.host.popupOwnerContext(guestWebContentsId)
    const adoptedTabId = ownerContext
      ? null
      : (this.unownedOwnerResolver?.(guestWebContentsId) ?? null)
    const ownerGuestWebContentsId =
      ownerContext?.rootGuestWebContentsId ??
      (adoptedTabId ? this.host.guestIdByPageId.get(adoptedTabId) : null) ??
      guestWebContentsId
    // Extension pages and chrome.downloads start their own downloads, never the agent's click.
    const isExtensionDownload = adoptedTabId !== null || this.claims.isExtensionDownload(item)
    const pending = isExtensionDownload ? null : this.claims.pendingOn(ownerGuestWebContentsId)
    const documentUrl = webContents.fromId(guestWebContentsId)?.getURL() ?? ''
    const decision = routeBrowserClientDownload({
      guestWebContentsId: ownerGuestWebContentsId,
      filename: requestedFilename,
      documentUrl,
      agentDownload: pending?.savePath === null
    })
    const claim =
      pending && decision.kind === (pending.savePath === null ? 'remote' : 'local') ? pending : null
    if (claim) {
      this.claims.take(ownerGuestWebContentsId)
    }
    const clientRoute =
      decision.kind === 'remote' ? decision.route : takeClaimedBrowserDownloadRoute(claim?.savePath)
    const standing =
      !claim && decision.kind === 'local' && !isExtensionDownload && ownerContext
        ? this.claims.standingFor({
            browserTabId: ownerContext.browserTabId,
            filename: requestedFilename,
            documentUrl
          })
        : null
    const destination = (() => {
      if (clientRoute) {
        return {
          filename: requestedFilename,
          savePath: clientRoute.stagingPath,
          reservationKey: null
        }
      }
      // Never fall back to local Downloads for an unresolved remote destination.
      if (decision.kind === 'blocked') {
        return null
      }
      const chosenPath = claim?.savePath ?? standing?.savePath ?? this.requestedSavePaths.get(item)
      if (chosenPath) {
        return { filename: path.basename(chosenPath), savePath: chosenPath, reservationKey: null }
      }
      try {
        return browserDownloadDestinationReservations.reserve(requestedFilename)
      } catch (error) {
        console.error('[browser-download] Failed to choose download destination:', error)
        return null
      }
    })()

    const fallbackSavePath = destination?.savePath ?? ''

    const download: ActiveDownload = {
      downloadId,
      guestWebContentsId,
      browserTabId: null,
      rendererWebContentsId: null,
      origin,
      // A standing claim's staging file name is private; show the one the page asked for.
      filename: (standing ? null : destination?.filename) ?? requestedFilename,
      totalBytes,
      mimeType,
      item,
      savePath: fallbackSavePath,
      reservationKey: destination?.reservationKey ?? null,
      clientRoute,
      remoteDestination: undefined,
      claimLabel: standing?.label ?? null,
      receivedBytes: 0,
      transientState: null,
      terminalEvent: null,
      startedSent: false,
      cleanup: null,
      onFinished: claim?.finish ?? standing?.finish ?? null
    }
    this.downloads.track(download)
    claim?.start(true)

    const browserTabId = ownerContext?.browserTabId ?? adoptedTabId
    if (browserTabId) {
      this.downloads.bindToTab(downloadId, browserTabId)
    } else {
      this.downloads.queueForRegistration(guestWebContentsId, downloadId)
    }

    if (!destination) {
      this.downloads.finish(
        downloadId,
        'failed',
        decision.kind === 'blocked'
          ? 'Could not save the download to the remote workspace.'
          : 'Could not choose a Downloads file name.'
      )
      try {
        item.cancel()
      } catch {
        // Cancellation can fail after the item is finalized.
      }
      return
    }

    try {
      item.setSavePath(destination.savePath)
    } catch (error) {
      console.error('[browser-download] Failed to set download destination:', error)
      this.downloads.finish(downloadId, 'failed', 'Failed to set download destination.')
      try {
        item.cancel()
      } catch {
        // setSavePath failure can leave the item finalized.
      }
      return
    }

    const updatedHandler = (_event: Electron.Event, state: 'progressing' | 'interrupted'): void => {
      download.receivedBytes = receivedBytesOf(download.item)
      if (stopOversizedRemoteDownload(this.downloads, download)) {
        return
      }
      if (state === 'interrupted' && isAwaitingManualResume(download.item)) {
        // Orca offers no manual resume; defer cancellation to avoid nested native observer updates.
        setImmediate(() => {
          if (
            this.downloads.isTracked(download) &&
            !download.terminalEvent &&
            isAwaitingManualResume(download.item)
          ) {
            this.downloads.cancel(downloadId, 'Download was interrupted.', 'failed')
          }
        })
        return
      }
      download.transientState = state
      this.downloads.sendProgress(download)
    }
    const doneHandler = (_event: Electron.Event, state: BrowserDownloadDoneState): void => {
      const status: BrowserDownloadFinishedEvent['status'] =
        state === 'completed' ? 'completed' : state === 'cancelled' ? 'canceled' : 'failed'
      const message = state === 'interrupted' ? 'Download was interrupted.' : 'Download failed.'
      const failure = status === 'failed' ? message : null
      if (download.clientRoute) {
        void settleClientHostedDownload(this.downloads, download, status, failure)
      } else if (status === 'completed' && standing?.confirm) {
        void confirmStandingDownload(download, standing.confirm)
          .then((reason) =>
            this.downloads.finish(downloadId, reason ? 'failed' : 'completed', reason)
          )
          .catch((error: unknown) =>
            console.warn('[browser-download] Could not report the claimed download.', error)
          )
      } else {
        this.downloads.finish(downloadId, status, failure)
      }
    }
    download.cleanup = (): void => {
      try {
        download.item.off('updated', updatedHandler)
        download.item.off('done', doneHandler)
      } catch {
        // The completed item may already be finalized.
      }
    }
    item.on('updated', updatedHandler)
    item.once('done', doneHandler)

    if (browserTabId) {
      this.downloads.sendStarted(downloadId)
    }
  }
}

function isAwaitingManualResume(item: Electron.DownloadItem): boolean {
  try {
    return item.getState() === 'interrupted' && item.canResume()
  } catch {
    return false
  }
}

function receivedBytesOf(item: Electron.DownloadItem): number {
  try {
    return Math.max(0, item.getReceivedBytes())
  } catch {
    return 0
  }
}
