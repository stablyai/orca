import type {
  BrowserDownloadFinishedEvent,
  BrowserDownloadProgressEvent,
  BrowserDownloadRequestedEvent
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import type { BrowserClientDownloadRoute } from '../../../client-hosts/file-transfers/browser-client-download-routing'

export type BrowserDownloadDoneState = 'completed' | 'cancelled' | 'interrupted'

/** Where a tab's download goes when nothing claimed it, and who hears it finish. */
export type StandingDownloadClaim = {
  savePath: string
  /** Where the person is told it went; savePath, and its file name, stay private. */
  label: string
  /** Returns a refusal or null. beginCommit ends cancellation before an irreversible save. */
  confirm?: (beginCommit: () => void) => Promise<string | null>
  finish: (event: BrowserDownloadFinishedEvent) => void
}

export type StandingDownloadClaimResolver = (download: {
  browserTabId: string
  filename: string
  /** The page (or popup) that started the download, so a claim can trust only its own document. */
  documentUrl: string
}) => StandingDownloadClaim | null

export type ActiveDownload = {
  downloadId: string
  guestWebContentsId: number
  browserTabId: string | null
  rendererWebContentsId: number | null
  deferredRendererId?: number | null
  origin: string
  filename: string
  totalBytes: number | null
  mimeType: string | null
  item: Electron.DownloadItem
  savePath: string
  reservationKey: string | null
  clientRoute: BrowserClientDownloadRoute | null
  remoteDestination: BrowserDownloadFinishedEvent['remoteDestination']
  claimLabel: string | null
  claimCommitting?: boolean
  receivedBytes: number
  transientState: BrowserDownloadProgressEvent['state']
  terminalEvent: BrowserDownloadFinishedEvent | null
  startedSent: boolean
  cleanup: (() => void) | null
  onFinished: ((event: BrowserDownloadFinishedEvent) => void) | null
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

export function downloadRequestedEvent(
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
