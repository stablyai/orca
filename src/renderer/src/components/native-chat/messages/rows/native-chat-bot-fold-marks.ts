// Distinct visual marks for a bot chat update fold: deduped by the mark drawn (two Claude workers
// share one Claude mark; each distinct bot avatar counts once), capped at the 3 most recent, ordered
// oldest-to-newest so the newest mark draws on top.
import type { Bot } from '../../../../../../shared/bot-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import {
  agentMessagePrimarySender,
  agentMessageSavedKind,
  agentMessageSenderIsSelfNamed
} from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageSessionWorker } from '../../../../../../shared/agent-session/view/messages/agent-message-dispatch'
import { nativeChatBotCardOf } from '../../../../../../shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'

export const MAX_BOT_FOLD_MARKS = 3

export type NativeChatBotFoldMarkEntry = {
  key: string
  message: NativeChatMessage
  kind: 'agent' | 'bot' | 'owner' | 'automation' | 'request'
}

export type NativeChatBotFoldMarkContext = {
  workers?: readonly OrchestrationSessionWorker[]
  bots?: readonly Bot[]
  chatBot?: Bot | null
}

function isAutomationUpdate(message: NativeChatMessage): boolean {
  return Boolean(
    message.automationRun ||
    message.automationSaved ||
    message.waitEnded ||
    message.blocks.some((block) => block.type === 'text' && block.automationResult)
  )
}

function isRequestUpdate(message: NativeChatMessage): boolean {
  if (message.role !== 'system') {
    return false
  }
  const notice = nativeChatNoticeBlock(message.blocks)
  const cardBlock =
    notice ??
    message.blocks.find((block) => block.type === 'text' && nativeChatBotCardOf(block) !== null)
  const card = cardBlock && cardBlock.type === 'text' ? nativeChatBotCardOf(cardBlock) : null
  return card?.kind === 'botRequest' || card?.kind === 'sentSessionRequest'
}

function senderMarkKey(
  message: NativeChatMessage,
  { workers = [], bots = [] }: NativeChatBotFoldMarkContext
): string {
  const from = message.from!
  const sender = agentMessagePrimarySender(from)
  const worker = agentMessageSessionWorker(message, workers)
  const sessionId = sender?.party.orcaSessionId
  if (sessionId) {
    const botBySession = bots.find((bot) => bot.chatSessionId === sessionId)
    if (botBySession) {
      return `bot:${botBySession.hostId}:${botBySession.id}`
    }
  }
  if (sender?.bot) {
    const label = sender.name ?? sender.party.address
    return sender.host
      ? `carried-bot:${sender.host}:${label}:${sender.botAvatar ?? ''}`
      : `bot:named:${label}`
  }
  const agentType = worker?.agent ?? agentMessageSavedKind(sender)
  if (!agentType && agentMessageSenderIsSelfNamed(sender)) {
    return 'terminal'
  }
  return `agent:${agentType ?? 'default'}`
}

export function nativeChatBotFoldMarkOf(
  message: NativeChatMessage,
  context: NativeChatBotFoldMarkContext = {}
): NativeChatBotFoldMarkEntry {
  if (message.from) {
    return { key: senderMarkKey(message, context), message, kind: 'agent' }
  }
  if (message.botItemNote) {
    if (message.botItemNote.by === 'owner') {
      return { key: 'owner', message, kind: 'owner' }
    }
    const key = context.chatBot ? `bot:${context.chatBot.hostId}:${context.chatBot.id}` : 'bot'
    return { key, message, kind: 'bot' }
  }
  if (isAutomationUpdate(message)) {
    return { key: 'automation', message, kind: 'automation' }
  }
  if (isRequestUpdate(message)) {
    return { key: 'request', message, kind: 'request' }
  }
  const key = context.chatBot ? `bot:${context.chatBot.hostId}:${context.chatBot.id}` : 'bot'
  return { key, message, kind: 'bot' }
}

/** Up to `MAX_BOT_FOLD_MARKS` most recent distinct marks, oldest first so the newest sits on top. */
export function nativeChatBotFoldMarks(
  updates: readonly NativeChatMessage[],
  context: NativeChatBotFoldMarkContext = {}
): NativeChatBotFoldMarkEntry[] {
  const seen = new Set<string>()
  const picked: NativeChatBotFoldMarkEntry[] = []
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const entry = nativeChatBotFoldMarkOf(updates[index]!, context)
    if (seen.has(entry.key)) {
      continue
    }
    seen.add(entry.key)
    picked.push(entry)
    if (picked.length >= MAX_BOT_FOLD_MARKS) {
      break
    }
  }
  return picked.toReversed()
}
