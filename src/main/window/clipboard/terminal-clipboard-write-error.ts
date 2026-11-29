import {
  CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR,
  isClipboardTextWriteTooLargeError
} from '../../../shared/clipboard/clipboard-text'
import {
  formatTerminalClipboardWriteFailure,
  type TerminalClipboardWriteFailureReason
} from '../../../shared/clipboard/terminal-clipboard-write-failure'
import {
  ClipboardPublisherBusyError,
  publishClipboardText,
  WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR
} from './clipboard-text-publisher'
import {
  CLIPBOARD_NATIVE_WRITE_FAILED_ERROR,
  CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR
} from './clipboard-text-write-verify'

const LOG_INTERVAL_MS = 60_000

export function classifyTerminalClipboardWriteError(
  error: unknown
): TerminalClipboardWriteFailureReason {
  if (error instanceof ClipboardPublisherBusyError) {
    return 'busy'
  }
  if (isClipboardTextWriteTooLargeError(error)) {
    return 'too-large'
  }
  const message = error instanceof Error ? error.message : ''
  if (message === CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR) {
    return 'unconfirmed'
  }
  if (message === CLIPBOARD_NATIVE_WRITE_FAILED_ERROR) {
    return 'native'
  }
  if (message === WAYLAND_CLIPBOARD_WRITE_FAILED_ERROR) {
    return 'wayland'
  }
  return 'unknown'
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/** Rethrows only a vetted message; logs the reason at most once a minute per reason, never the text. */
export function createTerminalClipboardWriteErrorReporter(deps: {
  now: () => number
  log: (
    message: string,
    details: { reason: string; suppressed: number; error: string; cause?: string }
  ) => void
}) {
  const lastLoggedAt = new Map<TerminalClipboardWriteFailureReason, number>()
  const suppressed = new Map<TerminalClipboardWriteFailureReason, number>()
  return (error: unknown): Error => {
    const reason = classifyTerminalClipboardWriteError(error)
    const now = deps.now()
    const last = lastLoggedAt.get(reason)
    if (last === undefined || now - last >= LOG_INTERVAL_MS) {
      // Main-process log only: the error and its native cause stay here for diagnosis.
      deps.log('[clipboard] terminal write failed', {
        reason,
        suppressed: suppressed.get(reason) ?? 0,
        error: describeError(error),
        ...(error instanceof Error && error.cause !== undefined
          ? { cause: describeError(error.cause) }
          : {})
      })
      lastLoggedAt.set(reason, now)
      suppressed.set(reason, 0)
    } else {
      suppressed.set(reason, (suppressed.get(reason) ?? 0) + 1)
    }
    if (reason === 'too-large') {
      // Already vetted; describeClipboardWriteFailure matches this message.
      return error instanceof Error ? error : new Error(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR)
    }
    return new Error(formatTerminalClipboardWriteFailure(reason))
  }
}

export const toTerminalClipboardWriteError = createTerminalClipboardWriteErrorReporter({
  now: () => Date.now(),
  log: (message, details) => console.warn(message, details)
})

export function publishTerminalClipboardText(text: unknown): Promise<void> {
  if (typeof text !== 'string') {
    // Input validation, not a clipboard failure: keep the publisher's own message.
    return publishClipboardText(text)
  }
  return publishClipboardText(text).catch((error: unknown) => {
    throw toTerminalClipboardWriteError(error)
  })
}
