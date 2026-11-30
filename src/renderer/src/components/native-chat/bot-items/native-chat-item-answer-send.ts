// A composer send bound to a Needs you question: posted once to that ask as the owner's answer on the
// item, refused by the host unless the ask still waits. It never reaches the agent. The words and the
// target stay on any failure; a retry of the same words reuses the request id, so a lost answer that
// did land isn't posted twice.
import { useCallback } from 'react'
import { botErrorMessage } from '../../bots/bot-presentation'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft
} from '../drafts/native-chat-composer-draft-store'
import { commentOnBotItem } from '../../bots/items/use-bot-items'
import { rereadBotItemView } from '../../bots/items/use-bot-item-view'
import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  clearNativeChatItemAnswerTargetIf,
  readNativeChatItemAnswerTarget,
  setNativeChatItemAnswerTarget,
  useNativeChatItemAnswerTarget,
  type NativeChatItemAnswerTarget
} from './native-chat-item-answer-target'

function hostCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** Posts `text` as the answer to the scope's target. Resolves true once the host took it. */
export async function sendNativeChatItemAnswer(
  scope: string,
  target: NativeChatItemAnswerTarget,
  text: string,
  onError: (message: string | null) => void
): Promise<boolean> {
  const requestId =
    target.pending?.text === text ? target.pending.requestId : createNonSecureContextUuid()
  const sent = { ...target, pending: { requestId, text } }
  setNativeChatItemAnswerTarget(scope, sent)
  try {
    await commentOnBotItem(
      target.bot,
      target.uid,
      text,
      [],
      requestId,
      target.questionEventId,
      false,
      [],
      [],
      true
    )
  } catch (error) {
    onError(
      hostCode(error) === 'item_changed'
        ? translate(
            'components.native-chat.itemAnswer.changed',
            'That question was answered or changed. Your reply is still here.'
          )
        : botErrorMessage(error)
    )
    // A refused ask re-reads, so its card shows what the host has now.
    rereadBotItemView(target.bot, target.uid)
    return false
  }
  onError(null)
  if (readNativeChatItemAnswerTarget(scope)?.pending?.requestId === requestId) {
    clearNativeChatItemAnswerTargetIf(scope, sent)
  }
  rereadBotItemView(target.bot, target.uid)
  return true
}

/** The composer's answer route: the question its draft is bound to, if any, and the send that posts
 *  the draft there (text only) and clears it once the host took it. */
export function useNativeChatItemAnswerSend({
  draftScopeKey,
  draft,
  hasAttachments,
  transport,
  setCaret
}: {
  draftScopeKey: string
  draft: string
  hasAttachments: boolean
  transport: { onError: (message: string | null) => void } | undefined
  setCaret: (caret: number) => void
}): { target: NativeChatItemAnswerTarget | null; send: () => void } {
  const target = useNativeChatItemAnswerTarget(transport ? draftScopeKey : null)
  const send = useCallback(() => {
    if (!target || !transport) {
      return
    }
    if (hasAttachments) {
      transport.onError(
        translate(
          'components.native-chat.itemAnswer.attachments',
          'Remove attachments to reply to a question.'
        )
      )
      return
    }
    const text = draft.trim()
    if (text === '') {
      return
    }
    const submitted = readNativeChatComposerDraft(draftScopeKey)
    void sendNativeChatItemAnswer(draftScopeKey, target, text, transport.onError).then((landed) => {
      if (landed && clearNativeChatComposerDraftIfUnchanged(draftScopeKey, submitted)) {
        setCaret(0)
      }
    })
  }, [draft, draftScopeKey, hasAttachments, setCaret, target, transport])
  return { target, send }
}
