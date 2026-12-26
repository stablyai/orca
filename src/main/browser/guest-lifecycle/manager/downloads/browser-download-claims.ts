import type { ActiveDownload } from './browser-active-download'
import { BrowserError } from '../../../browser-error'
import { hasClaimedBrowserDownloadRoute } from '../../../client-hosts/file-transfers/browser-client-download-routing'
import type { BrowserDownloadFinishedEvent } from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import type { PopupOwnerContext } from '../../popups/browser-popup-ownership'

export type BrowserDownloadClaim = {
  started: Promise<boolean>
  finished: Promise<BrowserDownloadFinishedEvent>
  release: () => void
}

/** Where a tab's download goes when nothing claimed it, and who hears it finish. */
export type StandingDownloadClaim = {
  savePath: string
  /** Where the person is told it went; savePath, and its file name, stay private. */
  label: string
  /** beginCommit ends cancellation before the final save. */
  confirm?: (beginCommit: () => void) => Promise<string | null>
  finish: (event: BrowserDownloadFinishedEvent) => void
}

export type StandingDownloadClaimResolver = (download: {
  browserTabId: string
  filename: string
  /** The page (or popup) that started the download, so a claim can trust only its own document. */
  documentUrl: string
}) => StandingDownloadClaim | null

type PendingDownloadClaim = {
  clickedGuestWebContentsId: number
  /** null: the page's host saves it, through the download relay. */
  savePath: string | null
  start: (started: boolean) => void
  finish: (event: BrowserDownloadFinishedEvent) => void
}

/** Who has asked for a tab's next download: an agent once, or a standing resolver. */
export class BrowserDownloadClaims {
  private readonly extensionDownloads = new WeakSet<Electron.DownloadItem>()
  private readonly claimsByGuestId = new Map<number, PendingDownloadClaim>()
  private standingClaim: StandingDownloadClaimResolver | null = null

  constructor(
    private readonly popupOwnerContext: (guestWebContentsId: number) => PopupOwnerContext | null
  ) {}

  /** Takes a tab's unclaimed downloads, however the page was clicked; an agent's own claim wins. */
  setStandingClaim(resolver: StandingDownloadClaimResolver | null): void {
    this.standingClaim = resolver
  }

  /** chrome.downloads items are the extension's, so an agent `download` claim never takes them. */
  markExtensionDownload(item: Electron.DownloadItem): void {
    this.extensionDownloads.add(item)
  }

  isExtensionDownload(item: Electron.DownloadItem): boolean {
    return this.extensionDownloads.has(item)
  }

  /** Agent `download`: saves the next download this tab (or its popups) starts to `savePath`, or,
   *  on a page another host owns, marks it as the agent's for that host to save. */
  claimNext(guestWebContentsId: number, savePath: string | null): BrowserDownloadClaim {
    // Claims live on the tab's root guest, where will-download and the popup policy look them up.
    const rootGuestWebContentsId = this.rootGuestId(guestWebContentsId)
    // The tab and its popups share one claim; a second would take the first one's download.
    if (this.claimsByGuestId.has(rootGuestWebContentsId)) {
      throw new BrowserError(
        'browser_download_busy',
        'Another download is already waiting on this tab or its popups.'
      )
    }
    const started = Promise.withResolvers<boolean>()
    const finished = Promise.withResolvers<BrowserDownloadFinishedEvent>()
    const claim: PendingDownloadClaim = {
      clickedGuestWebContentsId: guestWebContentsId,
      savePath,
      start: started.resolve,
      finish: finished.resolve
    }
    this.claimsByGuestId.set(rootGuestWebContentsId, claim)
    return {
      started: started.promise,
      finished: finished.promise,
      release: () => {
        if (this.claimsByGuestId.get(rootGuestWebContentsId) === claim) {
          this.claimsByGuestId.delete(rootGuestWebContentsId)
        }
      }
    }
  }

  /** An SSH host's agent claimed this tab's next download, whose file goes back to that host.
   *  Extension downloads never take that claim, so they stay refused. */
  awaitsHostRelay(guestWebContentsId: number, item: Electron.DownloadItem): boolean {
    if (this.extensionDownloads.has(item)) {
      return false
    }
    const savePath = this.claimsByGuestId.get(this.rootGuestId(guestWebContentsId))?.savePath
    return typeof savePath === 'string' && hasClaimedBrowserDownloadRoute(savePath)
  }

  isAwaitingFrom(guestWebContentsId: number, rootGuestWebContentsId: number): boolean {
    const claim = this.claimsByGuestId.get(rootGuestWebContentsId)
    return claim?.clickedGuestWebContentsId === guestWebContentsId
  }

  pendingOn(rootGuestWebContentsId: number): PendingDownloadClaim | undefined {
    return this.claimsByGuestId.get(rootGuestWebContentsId)
  }

  take(rootGuestWebContentsId: number): void {
    this.claimsByGuestId.delete(rootGuestWebContentsId)
  }

  standingFor(
    download: Parameters<StandingDownloadClaimResolver>[0]
  ): StandingDownloadClaim | null {
    return this.standingClaim?.(download) ?? null
  }

  private rootGuestId(guestWebContentsId: number): number {
    return this.popupOwnerContext(guestWebContentsId)?.rootGuestWebContentsId ?? guestWebContentsId
  }
}

export async function confirmStandingDownload(
  download: ActiveDownload,
  confirm: NonNullable<StandingDownloadClaim['confirm']>
): Promise<string | null> {
  try {
    return await confirm(() => {
      download.claimCommitting = true
    })
  } catch {
    return 'Download failed.'
  }
}
