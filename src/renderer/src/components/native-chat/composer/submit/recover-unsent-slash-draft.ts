import { captureNativeChatComposerSubmission } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { finishNativeChatComposerSubmission } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'

/** A slash send has no pending row to return its text. Call before the box is cleared. */
export function recoverUnsentSlashDraft(
  draftScopeKey: string,
  delivery: NativeChatSendHandle,
  writeRefused: () => boolean,
  onUnsent?: () => void
): void {
  if (!delivery.outcome) {
    return
  }
  const submission = captureNativeChatComposerSubmission(draftScopeKey)
  void delivery.outcome.then((outcome) => {
    // Canceled before Enter or refused by the host: uncertain, but the agent never ran it.
    const unsent =
      outcome === 'not-submitted' ||
      (outcome === 'uncertain' && (writeRefused() || delivery.enterSent?.() === false))
    finishNativeChatComposerSubmission(draftScopeKey, submission, unsent)
    if (unsent) {
      onUnsent?.()
    }
  })
}
