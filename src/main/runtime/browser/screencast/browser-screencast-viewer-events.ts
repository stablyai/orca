import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { addBrowserPagePromptViewer } from '../../../browser/guest-lifecycle/prompts/browser-page-prompt-viewers'
import { addBrowserFileChooserViewer } from '../../../browser/guest-lifecycle/prompts/browser-file-chooser-viewers'
import { addBrowserPrintViewer } from '../../../browser/guest-lifecycle/prompts/browser-print-viewers'
import { addBrowserClipboardViewer } from '../../../browser/guest-lifecycle/input/browser-streamed-clipboard-capture'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import { isBrowserEngineSidecarLaunch } from '../../rpc/callers/browser-engine-sidecar-launch'
import type { BrowserScreencastParams } from './browser-screencast-contracts'
import { watchScreencastDownloadsWithCopies } from './browser-screencast-download-watch'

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
        ? watchScreencastDownloadsWithCopies(page, pairedDeviceId, isBotShare === true, emit)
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
