// The note chat gives with each bot a message mentions, for the bots the owner mentions in an item's
// comment or answer. Only the owner's own mentions count: never a teammate's or an agent's, nor one an
// answer repeats from the agent's question or its quick replies, nor one in quoted text.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { parseBotItemEventId } from '#shared/bots/items/bot-items'
import { botMentionsAt, type BotMention } from '#shared/bots/turns/bot-mention-context'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemMail } from './bot-items-schema'

// An answer's lines join into one, so a quote there runs on to the line's end.
const QUOTED = /(^|\s)>.*$/gm

const target = ({ id, chatId, server, client }: BotMention): string =>
  JSON.stringify([id, chatId, server, client])

async function ownerMentions(
  store: Pick<BotItemsRemote, 'events'>,
  uid: string,
  { kind, actor, data }: BotItemEventRecord
): Promise<string[]> {
  if (
    kind !== 'commented' ||
    actor.kind !== 'owner' ||
    actor.person ||
    typeof data.text !== 'string'
  ) {
    return []
  }
  const words = data.text.replace(QUOTED, '$1')
  const mentions = botMentionsAt(words)
  if (mentions.length === 0 || typeof data.answers !== 'string') {
    return mentions.map(({ start, end }) => words.slice(start, end))
  }
  const askId = parseBotItemEventId(data.answers)
  const ask = askId === null ? undefined : (await store.events(uid, askId - 1, 1))[0]
  if (!ask || ask.id !== askId) {
    return []
  }
  const asked = new Set(stringsIn(ask.data).flatMap(botMentionsAt).map(target))
  return mentions
    .filter((mention) => !asked.has(target(mention)))
    .map(({ start, end }) => words.slice(start, end))
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  return value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : []
}

export async function botItemMailMentionNote(
  store: Pick<BotItemsRemote, 'events'> | null,
  changes: BotItemMail['changes'],
  noteFor: (message: AgentJournalMessageItem) => Promise<string | null>
): Promise<string | null> {
  if (!store) {
    return null
  }
  const mentions = await Promise.all(
    changes.map(({ event, item }) => ownerMentions(store, item.uid, event))
  )
  const text = mentions.flat().join(' ')
  return text ? noteFor({ kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }) : null
}
