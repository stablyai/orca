// A composer send bound to a Needs you question: posted once to that ask as the owner's answer on the
// item, refused by the host unless the ask still waits. It never reaches the agent. The words and the
// target stay on any failure; a retry of the same words reuses the request id, so a lost answer that
// did land isn't posted twice.
import { useCallback, useRef, useState } from 'react'
import { botHostTakes } from '../../bots/bot-host-capability'
import { readLiveBotHostIds } from '@/lib/bot-catalog-snapshot'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { BOTS_ITEM_ANSWER_LINE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../../../shared/agent-session/agent-session-attachments'
import { NATIVE_CHAT_PASTED_TEXT_TOKEN } from '../paste/native-chat-pasted-text-reference'
import { promptHasAttachmentReferences } from '../composer/editor/native-chat-prompt-document'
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
  useNativeChatItemAnswerTarget,
  type NativeChatItemAnswerTarget
} from './native-chat-item-answer-target'

function hostCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

const inFlight = new Set<string>()
const retries = new WeakMap<NativeChatItemAnswerTarget, { requestId: string; text: string }>()

export function itemAnswerHostAvailable(bot: BotRef): boolean {
  return (
    (bot.hostId === 'local' || readLiveBotHostIds().includes(bot.hostId)) &&
    botHostTakes(bot, BOTS_ITEM_ANSWER_LINE_RUNTIME_CAPABILITY)
  )
}

function attachmentRefusal(): string {
  return translate(
    'components.native-chat.itemAnswer.attachments',
    'Remove attachments to reply to a question.'
  )
}

export async function sendNativeChatItemAnswer(
  target: NativeChatItemAnswerTarget,
  text: string,
  onError: (message: string | null) => void
): Promise<boolean> {
  const key = JSON.stringify([
    botRefKey(target.bot),
    target.uid,
    target.questionEventId,
    target.answerLine
  ])
  if (inFlight.has(key)) {
    return false
  }
  if (!itemAnswerHostAvailable(target.bot)) {
    onError(
      translate(
        'components.native-chat.itemAnswer.hostUnavailable',
        'The item host cannot accept this reply right now.'
      )
    )
    return false
  }
  if (
    text.includes(AGENT_SESSION_ATTACHMENTS_DIR_NAME) ||
    NATIVE_CHAT_PASTED_TEXT_TOKEN.test(text)
  ) {
    onError(attachmentRefusal())
    return false
  }
  const previous = retries.get(target)
  const requestId = previous?.text === text ? previous.requestId : createNonSecureContextUuid()
  retries.set(target, { requestId, text })
  inFlight.add(key)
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
      target.answerLine
    )
    onError(null)
    return true
  } catch (error) {
    onError(
      hostCode(error) === 'item_changed'
        ? translate(
            'components.native-chat.itemAnswer.changed',
            'That question was answered or changed. Your reply is still here.'
          )
        : botErrorMessage(error)
    )
    return false
  } finally {
    inFlight.delete(key)
    rereadBotItemView(target.bot, target.uid)
  }
}

/** The composer's answer route: the question its draft is bound to, if any, and the send that posts
 *  the draft there (text only) and clears it once the host took it. */
export function useNativeChatItemAnswerSend({
  draftScopeKey,
  itemAnswerScopeKey = draftScopeKey,
  draft,
  hasAttachments,
  transport,
  setCaret
}: {
  draftScopeKey: string
  itemAnswerScopeKey?: string
  draft: string
  hasAttachments: boolean
  transport: { onError: (message: string | null) => void } | undefined
  setCaret: (caret: number) => void
}): { target: NativeChatItemAnswerTarget | null; sending: boolean; send: () => void } {
  const target = useNativeChatItemAnswerTarget(transport ? itemAnswerScopeKey : null)
  const [sendingTarget, setSendingTarget] = useState<NativeChatItemAnswerTarget | null>(null)
  const currentSend = useRef<NativeChatItemAnswerTarget | null>(null)
  const send = useCallback(() => {
    if (
      !target ||
      !transport ||
      currentSend.current === target ||
      readNativeChatItemAnswerTarget(itemAnswerScopeKey) !== target
    ) {
      return
    }
    const submitted = readNativeChatComposerDraft(draftScopeKey)
    if (
      hasAttachments ||
      submitted.images.length > 0 ||
      promptHasAttachmentReferences(submitted.document) ||
      Object.keys(submitted.pastedTextFiles ?? {}).length > 0
    ) {
      transport.onError(attachmentRefusal())
      return
    }
    const text = draft.trim()
    if (text === '') {
      return
    }
    const stillTargeted = () => readNativeChatItemAnswerTarget(itemAnswerScopeKey) === target
    currentSend.current = target
    setSendingTarget(target)
    void sendNativeChatItemAnswer(target, text, (message) => {
      if (stillTargeted()) {
        transport.onError(message)
      }
    }).then((landed) => {
      if (currentSend.current === target) {
        currentSend.current = null
        setSendingTarget(null)
      }
      if (
        landed &&
        stillTargeted() &&
        clearNativeChatComposerDraftIfUnchanged(draftScopeKey, submitted)
      ) {
        setCaret(0)
        clearNativeChatItemAnswerTargetIf(itemAnswerScopeKey, target)
      }
    })
  }, [draft, draftScopeKey, hasAttachments, itemAnswerScopeKey, setCaret, target, transport])
  return { target, sending: target !== null && sendingTarget === target, send }
}
