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
import type { BrowserDownloadFinishedEvent } from '#shared/browser/guest-lifecycle/browser-guest-events'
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

type DownloadOwner = {
  popup: PopupOwnerContext | null
  /** The tab an extension page or worker downloads for. */
  adoptedTabId: string | null
  /** The guest whose claims and remote host decide; a popup's is its opener's. */
  guestWebContentsId: number
  byExtension: boolean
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
    const requestedFilename = readItem(
      () => this.requestedFilenames.get(item) || item.getFilename() || 'download',
      'download'
    )
    const totalBytes = readItem(() => {
      const total = item.getTotalBytes()
      return total > 0 ? total : null
    }, null)
    const mimeType = readItem(() => item.getMimeType() || null, null)
    const origin = readItem(() => safeOrigin(item.getURL()), 'unknown')

    const owner = this.ownerOf(guestWebContentsId, item)
    const route = this.routeDownload(guestWebContentsId, owner, requestedFilename)
    const { claim, standing, clientRoute } = route
    const destination = this.chooseDestination(item, requestedFilename, route)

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
      savePath: destination?.savePath ?? '',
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

    const browserTabId = owner.popup?.browserTabId ?? owner.adoptedTabId
    if (browserTabId) {
      this.downloads.bindToTab(downloadId, browserTabId)
    } else {
      this.downloads.queueForRegistration(guestWebContentsId, downloadId)
    }

    if (!destination) {
      this.failUnstarted(
        download,
        route.decision.kind === 'blocked'
          ? 'Could not save the download to the remote workspace.'
          : 'Could not choose a Downloads file name.'
      )
      return
    }
    try {
      item.setSavePath(destination.savePath)
    } catch (error) {
      console.error('[browser-download] Failed to set download destination:', error)
      this.failUnstarted(download, 'Failed to set download destination.')
      return
    }

    this.followItem(download, standing)
    if (browserTabId) {
      this.downloads.sendStarted(downloadId)
    }
  }

  private ownerOf(guestWebContentsId: number, item: Electron.DownloadItem): DownloadOwner {
    const popup = this.host.popupOwnerContext(guestWebContentsId)
    const adoptedTabId = popup ? null : (this.unownedOwnerResolver?.(guestWebContentsId) ?? null)
    return {
      popup,
      adoptedTabId,
      guestWebContentsId:
        popup?.rootGuestWebContentsId ??
        (adoptedTabId ? this.host.guestIdByPageId.get(adoptedTabId) : null) ??
        guestWebContentsId,
      // Extension pages and chrome.downloads start their own downloads, never the agent's click.
      byExtension: adoptedTabId !== null || this.claims.isExtensionDownload(item)
    }
  }

  /** Stages client-hosted downloads for the remote workspace, and takes the claim that fits. */
  private routeDownload(guestWebContentsId: number, owner: DownloadOwner, filename: string) {
    const pending = owner.byExtension ? null : this.claims.pendingOn(owner.guestWebContentsId)
    const documentUrl = webContents.fromId(guestWebContentsId)?.getURL() ?? ''
    const decision = routeBrowserClientDownload({
      guestWebContentsId: owner.guestWebContentsId,
      filename,
      documentUrl,
      agentDownload: pending?.savePath === null
    })
    const claim =
      pending && decision.kind === (pending.savePath === null ? 'remote' : 'local') ? pending : null
    if (claim) {
      this.claims.take(owner.guestWebContentsId)
    }
    const clientRoute =
      decision.kind === 'remote' ? decision.route : takeClaimedBrowserDownloadRoute(claim?.savePath)
    const standing =
      !claim && decision.kind === 'local' && !owner.byExtension && owner.popup
        ? this.claims.standingFor({
            browserTabId: owner.popup.browserTabId,
            filename,
            documentUrl
          })
        : null
    return { decision, claim, clientRoute, standing }
  }

  /** Null when the file has nowhere to go. */
  private chooseDestination(
    item: Electron.DownloadItem,
    filename: string,
    { decision, claim, clientRoute, standing }: ReturnType<BrowserDownloadIntake['routeDownload']>
  ): { filename: string; savePath: string; reservationKey: string | null } | null {
    if (clientRoute) {
      return { filename, savePath: clientRoute.stagingPath, reservationKey: null }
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
      return browserDownloadDestinationReservations.reserve(filename)
    } catch (error) {
      console.error('[browser-download] Failed to choose download destination:', error)
      return null
    }
  }

  private failUnstarted(download: ActiveDownload, message: string): void {
    this.downloads.finish(download.downloadId, 'failed', message)
    try {
      download.item.cancel()
    } catch {
      // The item may already be finalized.
    }
  }

  /** Reports progress and the end of a download whose destination is set. */
  private followItem(
    download: ActiveDownload,
    standing: ReturnType<BrowserDownloadClaims['standingFor']>
  ): void {
    const { downloadId, item } = download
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
  }
}

/** A finalized item throws on every read. */
function readItem<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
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
