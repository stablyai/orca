import { useCallback, useEffect, useRef } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import {
  copySelectionOutcome,
  deliverCopySelectionOutcome,
  type CopySelectionNotice
} from './mobile-browser-copy-selection'
import { browserCopySelection } from './mobile-browser-command-operations'
import type { BrowserPageCommandSend } from './use-mobile-browser-request'

const NOTICES: Record<CopySelectionNotice, { key: string; fallback: string; ms?: number }> = {
  copied: { key: 'browser.pageMenu.selectionCopied', fallback: 'Selection copied' },
  tooLarge: {
    key: 'browser.pageMenu.selectionTooLarge',
    fallback: 'The selection is too large to copy.',
    ms: 2500
  },
  unreadable: {
    key: 'browser.pageMenu.copySelectionFailed',
    fallback: "Couldn't copy the selection",
    ms: 2000
  },
  empty: {
    key: 'browser.pageMenu.noSelection',
    fallback: 'Select text on the page first.',
    ms: 2000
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
    const notify = (notice: CopySelectionNotice): void => {
      if (notice === 'unreadable') {
        triggerError()
      }
      const { key, fallback, ms } = NOTICES[notice]
      onToast(translate(key, fallback), ms)
    }
    void sendBrowserRequest(
      async (rpc, page, options) => {
        const outcome = copySelectionOutcome(
          browserCopySelection.interpret(await browserCopySelection.request(rpc, page, options))
        )
        await deliverCopySelectionOutcome(outcome, {
          isPaneLive: () => mountedRef.current,
          writeText: (text) => clipboard.writeText(text),
          notify
        })
        return true
      },
      { suppressError: true }
    ).then((done) => {
      if (done === null && mountedRef.current) {
        notify('unreadable')
      }
    })
  }, [clipboard, onToast, sendBrowserRequest])
}
