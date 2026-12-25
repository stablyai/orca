import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  CLIPBOARD_TEXT_WRITE_MAX_BYTES,
  isClipboardTextByteLengthOverLimitWithYield
} from '../../../../src/shared/clipboard/clipboard-text'
import { translate } from '../../i18n/mobile-i18n'
import { useClipboardReader, type ClipboardReader } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import type { MobileBrowserPageInput } from './use-mobile-browser-page-input-queue'

type MobileBrowserPasteArgs = {
  disabled: boolean
  destinationKey: string
  expectedUrl?: string
  loading?: boolean
  onFocusMove?: MobileBrowserPageInput['onFocusMove']
  pruneStaleSteps?: () => void
  pasteText: (
    text: string,
    options?: { shouldSend?: () => boolean; expectUrl?: string }
  ) => Promise<boolean>
  onToast: (message: string, durationMs?: number) => void
  clipboard?: ClipboardReader
}

type MobileBrowserPasteResult = {
  paste: () => Promise<void>
  invalidate: () => void
}

function isReplyTooLargeError(error: unknown): boolean {
  return error instanceof Error && 'reason' in error && error.reason === 'reply-too-large'
}

/** Reads the device clipboard only on explicit tap so iOS never raises an unsolicited paste prompt. */
export function useMobileBrowserPaste({
  disabled,
  destinationKey,
  expectedUrl,
  loading,
  onFocusMove,
  pruneStaleSteps,
  pasteText,
  onToast,
  clipboard
}: MobileBrowserPasteArgs): MobileBrowserPasteResult {
  const defaultClipboard = useClipboardReader()
  const reader = clipboard ?? defaultClipboard
  const mountedRef = useRef(true)
  const disabledRef = useRef(disabled)
  const prevDisabledRef = useRef(disabled)
  const pastingRef = useRef(false)
  const destinationGenerationRef = useRef(0)
  const destinationKeyRef = useRef(destinationKey)
  const expectedUrlRef = useRef(expectedUrl)
  const pruneStaleStepsRef = useRef(pruneStaleSteps)
  const prevLoadingRef = useRef(loading ?? false)

  const bumpDestination = useCallback(() => {
    destinationGenerationRef.current += 1
    pruneStaleStepsRef.current?.()
  }, [])

  useLayoutEffect(() => {
    expectedUrlRef.current = expectedUrl
    pruneStaleStepsRef.current = pruneStaleSteps
  }, [expectedUrl, pruneStaleSteps])

  useLayoutEffect(() => {
    disabledRef.current = disabled
    if (disabled && !prevDisabledRef.current) {
      bumpDestination()
    }
    prevDisabledRef.current = disabled
  }, [bumpDestination, disabled])

  useLayoutEffect(() => {
    if (destinationKeyRef.current !== destinationKey) {
      destinationKeyRef.current = destinationKey
      bumpDestination()
    }
  }, [bumpDestination, destinationKey])

  useLayoutEffect(() => {
    const isLoading = loading ?? false
    if (!prevLoadingRef.current && isLoading) {
      bumpDestination()
    }
    prevLoadingRef.current = isLoading
  }, [bumpDestination, loading])

  useEffect(() => {
    if (!onFocusMove) {
      return undefined
    }
    return onFocusMove(bumpDestination)
  }, [bumpDestination, onFocusMove])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const paste = useCallback(async () => {
    if (disabledRef.current || pastingRef.current) {
      return
    }
    pastingRef.current = true
    const generation = destinationGenerationRef.current
    const tapUrl = expectedUrlRef.current
    const isCurrent = () =>
      mountedRef.current && !disabledRef.current && destinationGenerationRef.current === generation
    const isStale = () => !isCurrent()
    try {
      let text: string
      try {
        text = await reader.readText()
      } catch (error) {
        if (isStale()) {
          return
        }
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
        return
      }
      if (isStale()) {
        return
      }
      if (text.length === 0) {
        onToast(translate('browser.pageKeys.clipboardEmpty', 'Clipboard is empty'), 1500)
        return
      }
      if (await isClipboardTextByteLengthOverLimitWithYield(text, CLIPBOARD_TEXT_WRITE_MAX_BYTES)) {
        if (!isStale()) {
          triggerError()
          onToast(translate('session.useTerminalPaste.pasteTooLarge', 'Paste is too large.'), 1500)
        }
        return
      }
      if (isStale()) {
        return
      }
      await pasteText(text, { shouldSend: isCurrent, expectUrl: tapUrl })
    } finally {
      pastingRef.current = false
    }
  }, [onToast, pasteText, reader])

  return useMemo(() => ({ paste, invalidate: bumpDestination }), [bumpDestination, paste])
}
