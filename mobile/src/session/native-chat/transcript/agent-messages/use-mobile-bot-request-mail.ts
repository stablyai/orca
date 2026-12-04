// A question or handoff another bot sent: shown without Orca's notes to the agent only when the mail
// matches Orca's format exactly and this chat's host holds that request for this chat, as on desktop.
import { useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  botRequestMail,
  type BotRequestMail,
  type BotRequestMailPurpose
} from '../../../../../../src/shared/agent-session/view/messages/bot-request-mail'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { MobileNativeChatItemSourceContext } from '../projection/mobile-native-chat-item-read'
import { botRequestOutcomeRead } from '../bot-cards/mobile-bot-card-operations'

// A request's chat never changes, so the host's answer is kept per host connection, chat and message.
// Rows read it as an outside store, so a row drawn before the answer redraws when it comes. The
// oldest answer no mounted row shows is dropped past the cap; a shown row keeps its own.
const MAX_REMEMBERED = 500
const held = new WeakMap<RpcClient, Map<string, boolean>>()
const asking = new WeakMap<RpcClient, Set<string>>()
const showing = new WeakMap<RpcClient, Map<string, number>>()
const listeners = new Set<() => void>()

function remember(client: RpcClient, key: string, value: boolean): void {
  let answers = held.get(client)
  if (!answers) {
    answers = new Map()
    held.set(client, answers)
  }
  answers.set(key, value)
  if (answers.size > MAX_REMEMBERED) {
    const shown = showing.get(client)
    for (const old of answers.keys()) {
      if (!shown?.has(old)) {
        answers.delete(old)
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
  const confirmed = useSyncExternalStore(
    key === null ? ignore : subscribe,
    () => client !== null && key !== null && held.get(client)?.get(key) === true
  )
  useEffect(() => {
    if (client === null || key === null) {
      return
    }
    let rows = showing.get(client)
    if (!rows) {
      rows = new Map()
      showing.set(client, rows)
    }
    const shown = rows
    shown.set(key, (shown.get(key) ?? 0) + 1)
    return () => {
      const left = (shown.get(key) ?? 1) - 1
      if (left > 0) {
        shown.set(key, left)
      } else {
        shown.delete(key)
      }
    }
  }, [client, key])
  useEffect(() => {
    if (!key || !messageId || !client || !sessionId || held.get(client)?.has(key)) {
      return
    }
    let pending = asking.get(client)
    if (!pending) {
      pending = new Set()
      asking.set(client, pending)
    }
    if (pending.has(key)) {
      return
    }
    const asked = pending
    asked.add(key)
    void botRequestOutcomeRead
      .request(client, { messageId })
      // An older host names no chat, so its mail shows as it always has.
      .then((response) =>
        remember(client, key, botRequestOutcomeRead.interpret(response).chatId === sessionId)
      )
      // Unread, the mail shows as it always has; the next mount reads again.
      .catch(() => {})
      .finally(() => asked.delete(key))
  }, [client, key, messageId, sessionId])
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
  return t(
    'chat.agentMessage.botRequest.notesHidden',
    "Orca's notes to the agent are hidden. Copying the message includes them."
  )
}
