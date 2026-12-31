import type { BrowserDownloadFinishedEvent } from '#shared/browser/guest-lifecycle/browser-guest-events'
import type {
  BrowserScreencastDownloadResult,
  BrowserScreencastResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { addBrowserPagePromptViewer } from '../../../browser/guest-lifecycle/prompts/browser-page-prompt-viewers'
import { addBrowserFileChooserViewer } from '../../../browser/guest-lifecycle/prompts/browser-file-chooser-viewers'
import { addBrowserPrintViewer } from '../../../browser/guest-lifecycle/prompts/browser-print-viewers'
import { addBrowserClipboardViewer } from '../../../browser/guest-lifecycle/input/browser-streamed-clipboard-capture'
import { prepareBrowserDownloadCopy } from '../../../browser/guest-lifecycle/manager/downloads/browser-download-copy-offers'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import { isBrowserEngineSidecarLaunch } from '../../rpc/callers/browser-engine-sidecar-launch'
import type { BrowserScreencastParams } from './browser-screencast-contracts'

type ScreencastViewer = {
  emit?: (event: BrowserScreencastResult) => void
  pairedDeviceId?: string
  isBotShare?: boolean
}

/** Starts the page events this viewer asked for beyond frames; returns what stops them. */
export function startScreencastViewerEvents(
  page: { guestWebContentsId: number; browserPageId: string },
  params: Pick<
    BrowserScreencastParams,
    | 'pagePrompts'
    | 'fileChoosers'
    | 'agentCursor'
    | 'downloads'
    | 'downloadCopyStreams'
    | 'prints'
    | 'clipboardWrites'
    | 'clipboardViewerId'
  >,
  { emit, pairedDeviceId, isBotShare }: ScreencastViewer
): (() => void) | null {
  if (!emit) {
    return null
  }
  const stops: (() => void)[] = []
  // Only a paired device's answers can be checked.
  if (params.pagePrompts === 1 && pairedDeviceId) {
    stops.push(
      addBrowserPagePromptViewer(page.guestWebContentsId, {
        pairedDeviceId,
        ownerOnlyAllowed: !isBotShare,
        show: (request) => emit({ type: 'pagePrompt', request }),
        close: (requestId) => emit({ type: 'pagePromptClosed', requestId })
      })
    )
  }
  // The pickers this viewer's own input opens.
  if (params.fileChoosers === 1 && pairedDeviceId) {
    stops.push(
      addBrowserFileChooserViewer(page.guestWebContentsId, {
        pairedDeviceId,
        ask: (request) => emit({ type: 'fileChooser', request })
      })
    )
  }
  if (params.agentCursor === 1) {
    stops.push(
      browserManager.control.watchAgentCursor(page.browserPageId, (point) =>
        emit({ type: 'agentCursor', ...point })
      )
    )
  }
  if (params.downloads === 1) {
    stops.push(
      params.downloadCopyStreams === 1 && pairedDeviceId
        ? watchDownloadsWithCopies(page, pairedDeviceId, emit, isBotShare)
        : browserManager.downloads.watch(page.browserPageId, emit)
    )
  }
  // The print() calls this viewer's own input makes.
  if (params.prints === 1 && pairedDeviceId) {
    stops.push(addBrowserPrintViewer(page.guestWebContentsId, { pairedDeviceId, print: emit }))
  }
  // Async or dialog-interrupted clipboard writes this viewer's own input triggers.
  const clipboardViewerId =
    pairedDeviceId ?? (isBrowserEngineSidecarLaunch() ? params.clipboardViewerId : undefined)
  if (params.clipboardWrites === 1 && clipboardViewerId) {
    stops.push(
      addBrowserClipboardViewer(page.guestWebContentsId, {
        pairedDeviceId: clipboardViewerId,
        write: (text) => emit({ type: 'clipboardWrite', text })
      })
    )
  }
  return () => {
    for (const stop of stops) {
      stop()
    }
  }
}

const MAX_MISSED_DOWNLOADS = 64
const MISSED_DOWNLOAD_TTL_MS = 2 * 60_000

type DownloadListener = (event: BrowserScreencastDownloadResult) => void
const downloadViewers = new Map<string, DownloadListener>()
const missedDownloads = new Set<{
  key: string
  deliver: (emit: DownloadListener) => void
  expiry: NodeJS.Timeout
}>()

function watchDownloadsWithCopies(
  page: { guestWebContentsId: number; browserPageId: string },
  pairedDeviceId: string,
  emit: DownloadListener,
  isBotShare?: boolean
): () => void {
  const { browserPageId, guestWebContentsId } = page
  const key = JSON.stringify([pairedDeviceId, guestWebContentsId, browserPageId, !!isBotShare])
  const finish = createDownloadFinisher(key, pairedDeviceId)
  downloadViewers.set(key, emit)
  const stop = browserManager.downloads.watch(
    browserPageId,
    (event) => {
      if (event.type === 'downloadRequested') {
        emit(event)
      } else {
        void finish(event.download)
      }
    },
    { key, finish }
  )
  for (const notice of missedDownloads) {
    if (notice.key === key) {
      clearTimeout(notice.expiry)
      missedDownloads.delete(notice)
      notice.deliver(emit)
    }
  }
  return () => {
    stop()
    if (downloadViewers.get(key) === emit) {
      downloadViewers.delete(key)
    }
  }
}

/** Follow the download, never the old stream. The viewer can switch even during the file check. */
function createDownloadFinisher(
  key: string,
  pairedDeviceId: string
): (download: BrowserDownloadFinishedEvent) => Promise<void> {
  return async (download) => {
    const { status, savePath, remoteDestination, claimLabel } = download
    const offer =
      status === 'completed' && savePath && !remoteDestination && !claimLabel
        ? await prepareBrowserDownloadCopy(pairedDeviceId, savePath)
        : null
    const deliver = (emit: DownloadListener): void =>
      emit({ type: 'downloadFinished', download, ...(offer ? { copyId: offer() } : {}) })
    const viewer = downloadViewers.get(key)
    if (viewer) {
      deliver(viewer)
      return
    }
    const notice = {
      key,
      deliver,
      expiry: setTimeout(() => missedDownloads.delete(notice), MISSED_DOWNLOAD_TTL_MS).unref()
    }
    missedDownloads.add(notice)
    if (missedDownloads.size > MAX_MISSED_DOWNLOADS) {
      const oldest = missedDownloads.values().next().value!
      clearTimeout(oldest.expiry)
      missedDownloads.delete(oldest)
    }
  }
}
