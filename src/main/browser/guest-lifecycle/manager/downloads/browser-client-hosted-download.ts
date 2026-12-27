import { BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES } from '../../../../../shared/browser/client-hosting/browser-client-file-channel-protocol'
import type { BrowserDownloadFinishedEvent } from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import type { ActiveDownload } from './browser-active-download'
import type { BrowserPageDownloads } from './browser-page-downloads'

export async function settleClientHostedDownload(
  downloads: Pick<BrowserPageDownloads, 'finish'>,
  download: ActiveDownload,
  status: BrowserDownloadFinishedEvent['status'],
  failure: string | null
): Promise<void> {
  const route = download.clientRoute
  if (!route) {
    return
  }
  if (status !== 'completed') {
    download.clientRoute = null
    await route.abort().catch(() => undefined)
    downloads.finish(download.downloadId, status, failure)
    return
  }
  try {
    // Keep the route reachable so cancellation can abort a remote commit in progress.
    const remoteDestination = await route.complete(download.filename)
    download.clientRoute = null
    download.remoteDestination = remoteDestination
    // The local staged copy has been deleted.
    download.savePath = ''
    downloads.finish(download.downloadId, 'completed', null)
  } catch (error) {
    download.clientRoute = null
    if (download.terminalEvent) {
      // Cancellation already reported this outcome.
      return
    }
    console.error('[browser-download] Failed to save download to the remote workspace:', error)
    downloads.finish(
      download.downloadId,
      'failed',
      'Could not save the download to the remote workspace.'
    )
  }
}

/** Another host takes no more than the transfer cap; stop staging bytes it would refuse. */
export function stopOversizedRemoteDownload(
  downloads: Pick<BrowserPageDownloads, 'cancel'>,
  download: ActiveDownload
): boolean {
  if (
    !download.clientRoute ||
    download.receivedBytes <= BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES
  ) {
    return false
  }
  // Deferred like the other cancels made from a native progress update.
  setImmediate(() =>
    downloads.cancel(download.downloadId, 'The file is larger than 64 MB.', 'failed')
  )
  return true
}
