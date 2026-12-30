import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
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
const RECORD_WAIT_MS = 1_000

export type DmPostWrite = {
  externalId: string
  messageId: number
  done: Promise<void>
}
const identity = (id: string) => ({
  provider: 'orca' as const,
  clientMessageId: `telegram-post:${id}`
})

function dmSession(deps: TelegramBridgeDeps, externalId: string, botId: string) {
  const linked = deps.seam()?.linkedChat({ source: 'telegram', externalId }, botId)
  return linked?.bot?.kind === 'bot-chat' ? undefined : linked?.sessionId
}

type ConfirmedDmPost = {
  botId: string
  telegramBotId: string
  client: TelegramBotApiClient
  sent: TelegramMessage
  threadId?: number
  installationId?: string
}

export async function noteDmPost(
  deps: TelegramBridgeDeps,
  writes: Set<DmPostWrite>,
  { botId, telegramBotId, client, sent, threadId, installationId }: ConfirmedDmPost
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
  // Resaving the same bot replaces the client but keeps its installation.
  const isCurrent = () => {
    const current = deps.getClient(telegramBotId)
    return installationId
      ? current && deps.getInstallationId?.(telegramBotId) === installationId
      : current === client
  }
  const record = async () => {
    const chat = await deps.host().chat?.ensure()
    if (!chat) {
      return
    }
    const { journal } = await chat.conversation(sessionId)
    const fence = chat.deps.store.getConversation(sessionId)?.currentFence
    if (fence === undefined || dmSession(deps, externalId, botId) !== sessionId || !isCurrent()) {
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
    if (isCurrent()) {
      deps.stateStore.rememberDmPost(telegramBotId, id)
    }
  }
  const done = record().catch(() => console.warn('[telegram] could not record a sent DM'))
  const write: DmPostWrite = { externalId, messageId: sent.message_id, done }
  writes.add(write)
  // A reply can race the journal after the caller has received Telegram's success.
  void withTimeout(done, 30_000, undefined).then(() => writes.delete(write))
  await withTimeout(done, RECORD_WAIT_MS, undefined)
}

export async function pendingDmPosts(
  deps: TelegramBridgeDeps,
  writes: ReadonlySet<DmPostWrite>,
  routed: TelegramRoutedMessage
) {
  const { botRef, message, externalId } = routed
  const earlier = [...writes].filter(
    (w) => w.externalId === externalId && w.messageId < message.message_id
  )
  if (earlier.length) {
    await withTimeout(Promise.all(earlier.map((w) => w.done)), RECORD_WAIT_MS, [])
  }
  const pending = deps.stateStore.pendingDmPosts(
    botRef.telegramBotId,
    externalId,
    message.message_id
  )
  const quoted = routed.context.some((item) => item.kind === 'quoted')
    ? getRealReply(message)?.message_id
    : undefined
  if (!pending.length && quoted === undefined) {
    return null
  }
  const quotedId = quoted === undefined ? undefined : `${externalId}:${quoted}`
  const unquoted = pending.filter((id) => id !== quotedId)
  const notes = unquoted.length ? await readDmPosts(deps, routed, unquoted).catch(() => null) : null
  if (!notes && !quotedId) {
    return null
  }
  return {
    context: notes?.context ?? [],
    acknowledge: () =>
      deps.stateStore.acknowledgeDmPosts(botRef.telegramBotId, notes?.ids ?? [], quotedId)
  }
}

async function readDmPosts(
  deps: TelegramBridgeDeps,
  routed: TelegramRoutedMessage,
  unquoted: string[]
) {
  const { botRef, externalId } = routed
  const ids: string[] = []
  const context: ConnectorContextItem[] = []
  const sessionId = dmSession(deps, externalId, routed.bot.id)
  const chat = sessionId && (await deps.host().chat?.ensure())
  if (!sessionId || !chat) {
    return null
  }
  const reads = await chat.journalReads(sessionId)
  let floor = 0
  while (unquoted.length && context.length < MAX_CONTEXT_POSTS) {
    const batch = unquoted.slice(-MAX_CONTEXT_POSTS).toReversed()
    const rows = await reads.historyItems(batch.map((id) => agentJournalItemKey(identity(id))))
    const boundary = (await reads.contextFloor())?.sequence ?? 0
    if (boundary !== floor) {
      context.length = 0
      floor = boundary
    }
    for (const { item, removed } of rows.slice(0, batch.length)) {
      ids.push(unquoted.pop()!)
      if (!removed && item && item.sequence > floor && item.body.kind === 'status') {
        context.unshift({
          kind: 'bot',
          name: botRef.botUsername,
          text: item.body.text.slice(LABEL.length)
        })
        if (context.length === MAX_CONTEXT_POSTS) {
          break
        }
      }
    }
  }
  if (dmSession(deps, externalId, routed.bot.id) !== sessionId) {
    return null
  }
  if (unquoted.length) {
    context.unshift({ kind: 'more' })
  }
  return { ids, context }
}
