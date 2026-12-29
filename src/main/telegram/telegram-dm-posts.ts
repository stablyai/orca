import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import type { ConnectorContextItem } from '#shared/connectors/connector-cloud-contract'
import {
  getRealReply,
  telegramConversationExternalId,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramBridgeDeps } from './telegram-bridge'
import type { TelegramMessage } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { telegramTextWithLinks } from './telegram-linked-text'

const LABEL = 'Sent on Telegram:\n'
const MAX_CONTEXT_POSTS = 5
const identity = (id: string) => ({
  provider: 'orca' as const,
  clientMessageId: `telegram-post:${id}`
})

function dmSession(deps: TelegramBridgeDeps, externalId: string, botId: string) {
  const linked = deps.seam()?.linkedChat({ source: 'telegram', externalId }, botId)
  return linked?.bot?.kind === 'bot-chat' ? undefined : linked?.sessionId
}

export async function noteDmPost(
  deps: TelegramBridgeDeps,
  botId: string,
  telegramBotId: string,
  client: TelegramBotApiClient,
  sent: TelegramMessage,
  threadId?: number
): Promise<void> {
  const chatId = sent.chat.id
  if (sent.is_topic_message && !threadId) {
    return
  }
  const externalId = telegramConversationExternalId(
    threadId && threadId !== 1
      ? { telegramBotId, chatId, kind: 'topic', threadId }
      : { telegramBotId, chatId, kind: 'dm' }
  )
  const sessionId = dmSession(deps, externalId, botId)
  const text = telegramTextWithLinks(sent)
  if (!sessionId || !text) {
    return
  }
  const chat = await deps.host().chat?.ensure()
  if (!chat) {
    return
  }
  const { journal } = await chat.conversation(sessionId)
  const fence = chat.deps.store.getConversation(sessionId)?.currentFence
  if (
    fence === undefined ||
    dmSession(deps, externalId, botId) !== sessionId ||
    deps.getClient(telegramBotId) !== client
  ) {
    return
  }
  const id = `${externalId}:${sent.message_id}`
  await journal.appendItem(
    identity(id),
    {
      kind: 'status',
      text: LABEL + text,
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (deps.getClient(telegramBotId) === client) {
    deps.stateStore.rememberDmPost(telegramBotId, id)
  }
}

export async function pendingDmPosts(deps: TelegramBridgeDeps, routed: TelegramRoutedMessage) {
  const { botRef, message, externalId } = routed
  const ids = deps.stateStore.pendingDmPosts(botRef.telegramBotId, externalId, message.message_id)
  if (!ids.length) {
    return null
  }
  const sessionId = dmSession(deps, externalId, routed.bot.id)
  const chat = sessionId && (await deps.host().chat?.ensure())
  if (!sessionId || !chat) {
    return null
  }
  const context: ConnectorContextItem[] = []
  const quoted = routed.context.some((item) => item.kind === 'quoted')
    ? getRealReply(message)?.message_id
    : undefined
  const unquoted = ids.filter((id) => id !== `${externalId}:${quoted}`)
  const keys = unquoted.slice(-MAX_CONTEXT_POSTS)
  if (keys.length === 0) {
    return { ids, context }
  }
  const reads = await chat.journalReads(sessionId)
  const [rows, floor] = await Promise.all([
    reads.historyItems(keys.map((id) => agentJournalItemKey(identity(id)))),
    reads.contextFloor()
  ])
  if (dmSession(deps, externalId, routed.bot.id) !== sessionId) {
    return null
  }
  for (const { item, removed } of rows) {
    if (!removed && item && item.sequence > (floor?.sequence ?? 0) && item.body.kind === 'status') {
      context.push({
        kind: 'bot',
        name: botRef.botUsername,
        text: item.body.text.slice(LABEL.length)
      })
    }
  }
  if (context.length === MAX_CONTEXT_POSTS && unquoted.length > keys.length) {
    context.unshift({ kind: 'more' })
  }
  return { ids, context }
}
