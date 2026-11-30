import type { Dispatch, SetStateAction } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { displayBrowserUrl } from '../pane-view/browser-url'
import { shouldSurfaceBrowserError } from './mobile-browser-frame-state'

// error leaves page blocked after failed answer; pending token disables buttons for sole in-flight answer.
let lastDialogOccurrence = 0

export type BrowserDialogState = {
  /** Identifies one opened dialog, so a typed answer never carries into the next. */
  occurrence: number
  dialogType: string
  message: string
  defaultPromptText: string
  /** The asking frame's origin; null on older hosts and pages without one. */
  origin: string | null
  error?: string
  pending?: number
}

type ScreencastEvent = {
  type: string
  message?: string
  error?: { message?: string }
  dialogType?: string
  defaultPromptText?: string
  origin?: string | null
  tab?: { url?: string }
}

export function readScreencastEvent(payload: unknown): ScreencastEvent | null {
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('type' in payload) ||
    typeof payload.type !== 'string'
  ) {
    return null
  }
  const event: ScreencastEvent = { type: payload.type }
  if (
    'tab' in payload &&
    payload.tab &&
    typeof payload.tab === 'object' &&
    'url' in payload.tab &&
    typeof payload.tab.url === 'string'
  ) {
    event.tab = { url: payload.tab.url }
  }
  if (
    'error' in payload &&
    payload.error &&
    typeof payload.error === 'object' &&
    'message' in payload.error &&
    typeof payload.error.message === 'string'
  ) {
    event.error = { message: payload.error.message }
  }
  if ('message' in payload && typeof payload.message === 'string') {
    event.message = payload.message
  }
  if ('dialogType' in payload && typeof payload.dialogType === 'string') {
    event.dialogType = payload.dialogType
  }
  if ('defaultPromptText' in payload && typeof payload.defaultPromptText === 'string') {
    event.defaultPromptText = payload.defaultPromptText
  }
  if ('origin' in payload && typeof payload.origin === 'string') {
    event.origin = payload.origin
  }
  return event
}

type HandleScreencastEventArgs = {
  busyRef: { current: boolean }
  clearStartupTimer: () => void
  waitForDecodedFrame: boolean
  event: ScreencastEvent
  lastZoomResetUrlRef: { current: string }
  resetBrowserZoomState: () => void
  setAddressValue: Dispatch<SetStateAction<string>>
  setBusy: Dispatch<SetStateAction<boolean>>
  setDialog: Dispatch<SetStateAction<BrowserDialogState | null>>
  /** The host finished this stream, so no more frames come until the phone subscribes again. */
  setStreamStopped: Dispatch<SetStateAction<string | null>>
}

export function handleBrowserScreencastEvent(args: HandleScreencastEventArgs): void {
  const {
    busyRef,
    clearStartupTimer,
    event,
    lastZoomResetUrlRef,
    resetBrowserZoomState,
    setAddressValue,
    setBusy,
    setDialog,
    setStreamStopped
  } = args

  if (event.type === 'ready') {
    if (!args.waitForDecodedFrame) {
      clearStartupTimer()
      setStreamStopped(null)
      if (busyRef.current) {
        busyRef.current = false
        setBusy(false)
      }
    }
    if (typeof event.tab?.url === 'string') {
      setAddressValue(displayBrowserUrl(event.tab.url))
      if (event.tab.url !== lastZoomResetUrlRef.current) {
        lastZoomResetUrlRef.current = event.tab.url
        resetBrowserZoomState()
      }
    }
  } else if (event.type === 'end') {
    clearStartupTimer()
    if (busyRef.current) {
      busyRef.current = false
      setBusy(false)
    }
    // An error frame before the end already said why.
    setStreamStopped((current) => current ?? translate('browser.stream.stopped', 'Stream stopped'))
  } else if (event.type === 'dialog') {
    const dialogType = event.dialogType ?? 'alert'
    const message = event.message ?? 'Browser dialog'
    const nextOccurrence = (lastDialogOccurrence += 1)
    setDialog((current) => ({
      dialogType,
      message,
      defaultPromptText: event.defaultPromptText ?? '',
      origin: event.origin ?? null,
      // The host re-sends the dialog it still holds; only one opened after a close is a new occurrence.
      occurrence:
        current?.dialogType === dialogType && current.message === message
          ? current.occurrence
          : nextOccurrence
    }))
  } else if (event.type === 'dialogClosed') {
    setDialog(null)
  } else if (event.type === 'error') {
    clearStartupTimer()
    if (busyRef.current) {
      busyRef.current = false
      setBusy(false)
    }
    const message = event.message ?? event.error?.message ?? 'Browser stream failed.'
    // The host stops the stream after an error frame, so it offers Reconnect like an end.
    if (shouldSurfaceBrowserError(message)) {
      setStreamStopped(message)
    }
  }
}
