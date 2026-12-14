import { useCallback } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { copySelectionOutcome } from './mobile-browser-copy-selection'
import { browserCopySelection } from './mobile-browser-command-operations'
import type { BrowserPageCommandSend } from './use-mobile-browser-request'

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
  return useCallback(() => {
    void sendBrowserRequest(
      async (rpc, page, options) => {
        const outcome = copySelectionOutcome(
          browserCopySelection.interpret(await browserCopySelection.request(rpc, page, options))
        )
        if (outcome.kind === 'tooLarge') {
          onToast(
            translate('browser.pageMenu.selectionTooLarge', 'The selection is too large to copy.'),
            2500
          )
        } else if (outcome.kind === 'unreadable') {
          triggerError()
          onToast(
            translate('browser.pageMenu.copySelectionFailed', "Couldn't copy the selection"),
            2000
          )
        } else if (outcome.kind === 'empty') {
          onToast(translate('browser.pageMenu.noSelection', 'Select text on the page first.'), 2000)
        } else {
          await clipboard.writeText(outcome.text)
          onToast(translate('browser.pageMenu.selectionCopied', 'Selection copied'))
        }
        return true
      },
      { suppressError: true }
    ).then((done) => {
      if (done === null) {
        triggerError()
        onToast(
          translate('browser.pageMenu.copySelectionFailed', "Couldn't copy the selection"),
          2000
        )
      }
    })
  }, [clipboard, onToast, sendBrowserRequest])
}
