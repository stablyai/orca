// A question or handoff another bot sent: shown without Orca's notes to the agent only when the mail
// matches Orca's format exactly and the host confirms the request was sent to this chat. The host
// alone writes those notes and the request's record as it admits the mail, which is what ties the
// sender and the notes to that request.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { BotRequestCardReading } from '../../../../../../shared/bots/bot-request-card'
import {
  botRequestMail,
  type BotRequestMail,
  type BotRequestMailPurpose
} from '../../../../../../shared/agent-session/view/messages/bot-request-mail'
import { createBotRequestMailAnswers } from '../../../../../../shared/agent-session/view/messages/bot-request-mail-answers'

// The host's answers, kept per host, chat and message; rows read them as an outside store.
const answers = createBotRequestMailAnswers()

// Mail that is no request never redraws for an answer.
const ignore = (): (() => void) => () => {}

/** For fixtures and tests: the host's answer for a request, as if it had been read. */
export function rememberBotRequestMailChat(
  target: RuntimeClientTarget,
  sessionId: string,
  messageId: string,
  chatId: string | null
): void {
  answers.settle(JSON.stringify([target, sessionId, messageId]), chatId === sessionId)
}

/** The request, or null to show the mail as it always has; null until the host answers. */
export function useBotRequestMail(
  blocks: readonly NativeChatBlock[],
  from: AgentMessageSource,
  shortened: boolean | undefined,
  target: RuntimeClientTarget | undefined,
  sessionId: string | undefined
): BotRequestMail | null {
  const request = useMemo(() => botRequestMail(blocks, from, shortened), [blocks, from, shortened])
  const messageId = request?.messageId
  const key =
    messageId && target && sessionId ? JSON.stringify([target, sessionId, messageId]) : null
  const subscribe = useMemo(
    () => (key === null ? ignore : (listener: () => void) => answers.subscribe(key, listener)),
    [key]
  )
  const confirmed = useSyncExternalStore(subscribe, () => key !== null && answers.confirmed(key))
  useEffect(() => (key === null ? undefined : answers.show(key)), [key])
  useEffect(() => {
    if (!key || !messageId || !target || !sessionId || !answers.startAsking(key)) {
      return
    }
    void callRuntimeRpc<BotRequestCardReading>(target, 'bots.request.outcome', { messageId })
      // The host names the request's chat only when it holds a request for this message; an older
      // host names none, so its mail shows as it always has.
      .then((reading) => answers.settle(key, reading?.chatId === sessionId))
      // Unread, the mail shows as it always has; the next mount reads again.
      .catch(() => answers.settle(key, undefined))
  }, [key, messageId, target, sessionId])
  return confirmed ? request : null
}

export function botRequestKindWord(purpose: BotRequestMailPurpose, t: Translate): string {
  return purpose === 'question'
    ? t('components.native-chat.agentMessage.botRequest.kind.question', 'Question')
    : t('components.native-chat.agentMessage.botRequest.kind.handoff', 'Handoff')
}

export function botRequestLead(purpose: BotRequestMailPurpose, t: Translate): string {
  return purpose === 'question'
    ? t('components.native-chat.agentMessage.botRequest.row.question', 'Question from')
    : t('components.native-chat.agentMessage.botRequest.row.handoff', 'Handoff from')
}

export function botRequestNotesHidden(t: Translate): string {
  return t(
    'components.native-chat.agentMessage.botRequest.notesHidden',
    'Copy includes hidden notes.'
  )
}

export function botRequestHandoffMeaning(t: Translate): string {
  return t(
    'components.native-chat.agentMessage.botRequest.handoffMeaning',
    "Handoff: this chat's agent now owns the job."
  )
}
