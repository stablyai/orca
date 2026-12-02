import {
  NativeChatSendAttemptSuperseded,
  NativeChatUnreadableStagedFiles
} from '../../../drafts/native-chat-staged-browser-tokens'

/** How a reserved send ends when preparing its attachments failed. */
export function settleStructuredAgentSessionPreparationFailure(
  reservation: {
    fail: (notice: string, unreadable?: ReadonlySet<string>) => void
    release: () => void
  },
  error: unknown
): void {
  if (error instanceof NativeChatSendAttemptSuperseded) {
    // Stopped, dropped or its whole draft removed meanwhile: nothing goes out, nothing comes back.
    reservation.release()
  } else if (error instanceof NativeChatUnreadableStagedFiles) {
    reservation.fail('', error.tokens)
  } else {
    reservation.fail(error instanceof Error ? error.message : String(error))
  }
}
