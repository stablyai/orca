// Item notes in chats: the quiet line a bot chat shows for item changes. The bot's own write shows in
// the chat that made it; a change the item's chat didn't make shows where its mail lands. Display only.
import {
  BOT_ITEM_LINK_COMMAND_NOTE,
  botItemNoteEntry,
  type AgentJournalBotItemNoteItem,
  type BotItemNoteBy
} from '#shared/bots/items/bot-item-note'
import { normalizeBotItemOwner, type BotItemOwner } from '#shared/bots/items/bot-item-owner'
import { botItemEventId, type BotItemLinkView } from '#shared/bots/items/bot-items'
import { botItemAskOf } from '#shared/bots/items/bot-item-ask'
import { appendOrcaChatCard } from '../../runtime/orca-chat-card'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

/** `links`: the item's links as the wire shows them, which name a write's new links. */
type Change = {
  event: BotItemEventRecord
  item: BotItemRecord
  links?: readonly BotItemLinkView[]
}

export function botItemNote(
  noteId: string,
  by: BotItemNoteBy,
  changes: readonly Change[],
  owner?: BotItemOwner | null
): AgentJournalBotItemNoteItem | null {
  const entries = changes.flatMap(({ event, item, links }) => noteEntry(event, item, links) ?? [])
  const normalizedOwner = owner ? normalizeBotItemOwner(owner.botId, owner.name) : null
  return entries.length > 0
    ? {
        kind: 'bot-item-note',
        noteId,
        by,
        entries,
        ...(normalizedOwner ? { owner: normalizedOwner } : {})
      }
    : null
}

function noteEntry(event: Change['event'], item: Change['item'], links: Change['links']) {
  const entry = botItemNoteEntry(event, item, links)
  if (entry?.event !== 'commented' || event.actor.kind === 'owner') {
    return entry
  }
  const question = botItemAskOf(event.data)
    ?.questions.map(({ prompt }) => prompt)
    .join('\n')
  return question ? { ...entry, question: { id: botItemEventId(event.id), text: question } } : entry
}

/** Draws a note in `sessionId`'s chat, when this host runs it. */
export async function appendBotItemNote(
  sessionId: string,
  note: AgentJournalBotItemNoteItem | null
): Promise<boolean> {
  return note ? appendOrcaChatCard(sessionId, note, 'showing an item change in its chat') : true
}

/** The events one write made on one item: those up to `lastId` sharing its time and author. */
function eventsOfOneWrite(
  events: readonly BotItemEventRecord[],
  lastId: number
): BotItemEventRecord[] {
  const last = events.find((event) => event.id === lastId)
  if (!last) {
    return []
  }
  const author = JSON.stringify(last.actor)
  return events.filter(
    (event) =>
      event.id <= lastId &&
      event.createdAt === last.createdAt &&
      JSON.stringify(event.actor) === author
  )
}

/** Shows one bot write in the chat that made it, and returns its events; `links` names its new links,
 *  which draw a line of their own only with `linkCommand`. */
export async function noteBotItemWrite(
  store: Pick<BotItemsRemote, 'events'>,
  sessionId: string,
  item: BotItemRecord,
  eventId: number,
  links: readonly BotItemLinkView[] | undefined,
  linkCommand = false
): Promise<BotItemEventRecord[]> {
  const recent = await store.events(item.uid, Math.max(0, eventId - 8), 16)
  const write = eventsOfOneWrite(recent, eventId)
  const changes = write.map((event) => ({ event, item, links }))
  const noteId = `${linkCommand ? BOT_ITEM_LINK_COMMAND_NOTE : ''}w${eventId}`
  await appendBotItemNote(sessionId, botItemNote(noteId, 'bot', changes))
  return write
}
