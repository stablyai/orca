import { useCallback, useEffect, useRef } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import {
  copySelectionOutcome,
  deliverCopySelectionOutcome,
  type CopySelectionNotice
} from './mobile-browser-copy-selection'
import { startClipboardAction } from './browser-clipboard-action'
import { browserCopySelection } from './mobile-browser-command-operations'
import type { BrowserPageCommandSend } from './use-mobile-browser-request'

function noticeMessage(notice: CopySelectionNotice): { text: string; ms?: number } {
  switch (notice) {
    case 'copied':
      return { text: translate('browser.pageMenu.selectionCopied', 'Selection copied') }
    case 'tooLarge':
      return {
        text: translate(
          'browser.pageMenu.selectionTooLarge',
          'The selection is too large to copy.'
        ),
        ms: 2500
      }
    case 'unreadable':
      return {
        text: translate('browser.pageMenu.copySelectionFailed', "Couldn't copy the selection"),
        ms: 2000
      }
    case 'empty':
      return {
        text: translate('browser.pageMenu.noSelection', 'Select text on the page first.'),
        ms: 2000
      }
  }
}

/** Copies the host page's selection to the phone's clipboard; not queued, since the selection is whatever the page shows now. */
export function useMobileBrowserCopySelection({
  sendBrowserRequest,
  onToast
}: {
  sendBrowserRequest: (
    send: BrowserPageCommandSend,
    options?: { suppressError?: boolean }
  ) => Promise<unknown>
  onToast: (message: string, durationMs?: number) => void
}): () => void {
  const clipboard = useClipboardWriter()
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  return useCallback(() => {
    const isLatest = startClipboardAction()
    const notify = (notice: CopySelectionNotice): void => {
      if (notice === 'unreadable') {
        triggerError()
      }
      const { text, ms } = noticeMessage(notice)
      onToast(text, ms)
    }
    void sendBrowserRequest(
      async (rpc, page, options) => {
        const outcome = copySelectionOutcome(
          browserCopySelection.interpret(await browserCopySelection.request(rpc, page, options))
        )
        await deliverCopySelectionOutcome(outcome, {
          isCurrent: () => mountedRef.current && isLatest(),
          writeText: (text) => clipboard.writeText(text),
          notify
        })
        return true
      },
      { suppressError: true }
    ).then((done) => {
      if (done === null && mountedRef.current && isLatest()) {
        notify('unreadable')
      }
    })
  }, [clipboard, onToast, sendBrowserRequest])
}
