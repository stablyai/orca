import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  CLIPBOARD_TEXT_WRITE_MAX_BYTES,
  isClipboardTextByteLengthOverLimitWithYield
} from '../../../../src/shared/clipboard/clipboard-text'
import { translate } from '../../i18n/mobile-i18n'
import { useClipboardReader, type ClipboardReader } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'

type MobileBrowserPasteArgs = {
  disabled: boolean
  pasteText: (text: string) => Promise<boolean>
  onToast: (message: string, durationMs?: number) => void
  clipboard?: ClipboardReader
}

function isReplyTooLargeError(error: unknown): boolean {
  return error instanceof Error && 'reason' in error && error.reason === 'reply-too-large'
}

/** Reads the device clipboard only on explicit tap so iOS never raises an unsolicited paste prompt. */
export function useMobileBrowserPaste({
  disabled,
  pasteText,
  onToast,
  clipboard
}: MobileBrowserPasteArgs): () => Promise<void> {
  const defaultClipboard = useClipboardReader()
  const reader = clipboard ?? defaultClipboard
  const mountedRef = useRef(true)
  const disabledRef = useRef(disabled)
  const pastingRef = useRef(false)
  useLayoutEffect(() => {
    disabledRef.current = disabled
  }, [disabled])
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  return useCallback(async () => {
    if (disabledRef.current || pastingRef.current) {
      return
    }
    pastingRef.current = true
    try {
      let text: string
      try {
        text = await reader.readText()
      } catch (error) {
        if (mountedRef.current) {
          triggerError()
          onToast(
            isReplyTooLargeError(error)
              ? translate('session.useTerminalPaste.pasteTooLarge', 'Paste is too large.')
              : translate(
                  'session.useTerminalPaste.clipboardReadFailed',
                  "Couldn't read the clipboard"
                ),
            1500
          )
        }
        return
      }
      if (!mountedRef.current || disabledRef.current) {
        return
      }
      if (text.length === 0) {
        onToast(translate('browser.pageKeys.clipboardEmpty', 'Clipboard is empty'), 1500)
        return
      }
      if (await isClipboardTextByteLengthOverLimitWithYield(text, CLIPBOARD_TEXT_WRITE_MAX_BYTES)) {
        if (mountedRef.current && !disabledRef.current) {
          triggerError()
          onToast(translate('session.useTerminalPaste.pasteTooLarge', 'Paste is too large.'), 1500)
        }
        return
      }
      if (!mountedRef.current || disabledRef.current) {
        return
      }
      await pasteText(text)
    } finally {
      pastingRef.current = false
    }
  }, [onToast, pasteText, reader])
}
