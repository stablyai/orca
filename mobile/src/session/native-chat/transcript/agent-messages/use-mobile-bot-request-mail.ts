// A question or handoff another bot sent: shown without Orca's notes to the agent only when the mail
// matches Orca's format exactly and the host confirms the request was sent to this chat, as on
// desktop. The host alone writes those notes and the request's record as it admits the mail.
import { useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  botRequestMail,
  type BotRequestMail,
  type BotRequestMailPurpose
} from '../../../../../../src/shared/agent-session/view/messages/bot-request-mail'
import {
  createBotRequestMailAnswers,
  type BotRequestMailAnswers
} from '../../../../../../src/shared/agent-session/view/messages/bot-request-mail-answers'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { MobileNativeChatItemSourceContext } from '../projection/mobile-native-chat-item-read'
import { botRequestOutcomeRead } from '../bot-cards/mobile-bot-card-operations'

// The host's answers, kept per host connection, chat and message; rows read them as an outside store.
const answersByClient = new WeakMap<RpcClient, BotRequestMailAnswers>()

function answersOf(client: RpcClient): BotRequestMailAnswers {
  let answers = answersByClient.get(client)
  if (!answers) {
    answers = createBotRequestMailAnswers()
    answersByClient.set(client, answers)
  }
  return answers
}

// Mail that is no request never redraws for an answer.
const ignore = (): (() => void) => () => {}

/** The request, or null to show the mail as it always has; null until the host answers. */
export function useMobileBotRequestMail(
  message: NativeChatMessage,
  from: AgentMessageSource
): BotRequestMail | null {
  const source = useContext(MobileNativeChatItemSourceContext)
  const client = source?.client ?? null
  const sessionId = source?.sessionId ?? null
  const request = useMemo(
    () => botRequestMail(message.blocks, from, message.shortened),
    [message.blocks, from, message.shortened]
  )
  const messageId = request?.messageId
  const key = messageId && sessionId ? JSON.stringify([sessionId, messageId]) : null
  const answers = client === null || key === null ? null : answersOf(client)
  const subscribe = useMemo(
    () =>
      answers === null || key === null
        ? ignore
        : (listener: () => void) => answers.subscribe(key, listener),
    [answers, key]
  )
  const confirmed = useSyncExternalStore(
    subscribe,
    () => answers !== null && key !== null && answers.confirmed(key)
  )
  useEffect(
    () => (answers === null || key === null ? undefined : answers.show(key)),
    [answers, key]
  )
  useEffect(() => {
    if (!answers || !client || !key || !messageId || !sessionId || !answers.startAsking(key)) {
      return
    }
    void botRequestOutcomeRead
      .request(client, { messageId })
      // The host names the request's chat only when it holds a request for this message; an older
      // host names none, so its mail shows as it always has.
      .then((response) =>
        answers.settle(key, botRequestOutcomeRead.interpret(response).chatId === sessionId)
      )
      // Unread, the mail shows as it always has; the next mount reads again.
      .catch(() => answers.settle(key, undefined))
  }, [answers, client, key, messageId, sessionId])
  return confirmed ? request : null
}

export function mobileBotRequestKind(purpose: BotRequestMailPurpose, t: Translate): string {
  return purpose === 'question'
    ? t('chat.agentMessage.botRequest.kind.question', 'Question')
    : t('chat.agentMessage.botRequest.kind.handoff', 'Handoff')
}

export function mobileBotRequestLead(purpose: BotRequestMailPurpose, t: Translate): string {
  return purpose === 'question'
    ? t('chat.agentMessage.botRequest.row.question', 'Question from')
    : t('chat.agentMessage.botRequest.row.handoff', 'Handoff from')
}

export function mobileBotRequestNotesHidden(t: Translate): string {
  return t('chat.agentMessage.botRequest.notesHidden', 'Copy includes hidden notes.')
}

export function mobileBotRequestHandoffMeaning(t: Translate): string {
  return t(
    'chat.agentMessage.botRequest.handoffMeaning',
    "Handoff: this chat's agent now owns the job."
  )
}
