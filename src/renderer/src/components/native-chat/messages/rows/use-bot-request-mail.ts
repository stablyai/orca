// A question or handoff another bot sent: shown without Orca's notes to the agent only when the mail
// matches Orca's format exactly and this chat's host holds that request for this chat.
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

// A request's chat never changes, so the host's answer is kept per host, chat and message. Rows read
// it as an outside store, so a row drawn before the answer redraws when it comes. The oldest answer
// no mounted row shows is dropped past the cap; a shown row keeps its own.
const MAX_REMEMBERED = 500
const held = new Map<string, boolean>()
const asking = new Set<string>()
const showing = new Map<string, number>()
const listeners = new Set<() => void>()

function remember(key: string, value: boolean): void {
  held.set(key, value)
  if (held.size > MAX_REMEMBERED) {
    for (const old of held.keys()) {
      if (!showing.has(old)) {
        held.delete(old)
        break
      }
    }
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Mail that is no request never redraws for an answer.
const ignore = (): (() => void) => () => {}

/** For fixtures: the host's answer for a request, as if it had been read. */
export function rememberBotRequestMailChat(
  target: RuntimeClientTarget,
  sessionId: string,
  messageId: string,
  chatId: string | null
): void {
  remember(JSON.stringify([target, sessionId, messageId]), chatId === sessionId)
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
  const confirmed = useSyncExternalStore(
    key === null ? ignore : subscribe,
    () => key !== null && held.get(key) === true
  )
  useEffect(() => {
    if (key === null) {
      return
    }
    showing.set(key, (showing.get(key) ?? 0) + 1)
    return () => {
      const rows = (showing.get(key) ?? 1) - 1
      if (rows > 0) {
        showing.set(key, rows)
      } else {
        showing.delete(key)
      }
    }
  }, [key])
  useEffect(() => {
    if (!key || !messageId || !target || !sessionId || held.has(key) || asking.has(key)) {
      return
    }
    asking.add(key)
    void callRuntimeRpc<BotRequestCardReading>(target, 'bots.request.outcome', { messageId })
      // An older host names no chat, so its mail shows as it always has.
      .then((reading) => remember(key, reading?.chatId === sessionId))
      // Unread, the mail shows as it always has; the next mount reads again.
      .catch(() => {})
      .finally(() => asking.delete(key))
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
    "Orca's notes to the agent are hidden. Copying the message includes them."
  )
}
