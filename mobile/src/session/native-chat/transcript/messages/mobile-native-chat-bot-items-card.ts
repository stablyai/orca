// An item note's rows: one per item with what happened to it, asks as their own rows, and the owner's
// comments with their item's row. The words still come from the shared note lines.
import type {
  BotItemNoteItem,
  BotItemNoteView
} from '../../../../../../src/shared/bots/items/bot-item-note'
import {
  botItemNoteLines,
  botItemNoteRunLine,
  type BotItemNoteAskPreview,
  type BotItemNoteLine,
  type BotItemNoteLineChat
} from '../../../../../../src/shared/bots/items/bot-item-note-lines'
import type { BotItemNoteLineResult } from '../../../../../../src/shared/bots/items/bot-item-note-acts'
import { botItemStatusName } from '../../../../../../src/shared/bots/items/bot-item-status-name'
import type { BotItemCommentImage } from '../../../../../../src/shared/bots/items/bot-items'
import { resolveBotItemOwnerName } from '../../../../../../src/shared/bots/items/bot-item-owner'
import type { Translate } from '../../../../i18n/mobile-i18n'

/** `key`: its place among the note's comments, which a note never reorders. */
export type BotItemsCardComment = { key: string; text: string; images?: BotItemCommentImage[] }

export type BotItemsCardRow = {
  key: string
  item: BotItemNoteItem
  result: BotItemNoteLineResult
  /** What the bot linked to it. */
  link?: string
  /** The owner's closing note, or a folded run's first → last. */
  detail?: string
  askPreview?: BotItemNoteAskPreview
  comments: BotItemsCardComment[]
}

/** A question still waiting on the owner. */
export const botItemsCardWaits = (row: BotItemsCardRow): boolean =>
  row.result.kind === 'ask' && row.item.status === 'needs_you'

/** The items a turn only changed: nothing asked, and no comment to read. */
export const botItemsCardOthers = (rows: readonly BotItemsCardRow[]): BotItemsCardRow[] =>
  rows.filter((row) => row.result.kind !== 'ask' && row.comments.length === 0)

/** "3 items added", from what happened to all of them. */
export function botItemsCardSummary(rows: readonly BotItemsCardRow[], t: Translate): string | null {
  const count = rows.length
  if (count === 0) {
    return null
  }
  return rows.every((row) => row.result.kind === 'added')
    ? t('bots.items.chat.card.itemsAdded', '{{count}} items added', {
        count,
        defaultValue_one: '{{count}} item added'
      })
    : rows.every((row) => row.item.status === 'done')
      ? t('bots.items.chat.card.itemsDone', '{{count}} items done', {
          count,
          defaultValue_one: '{{count}} item done'
        })
      : t('bots.items.chat.card.itemsUpdated', '{{count}} items updated', {
          count,
          defaultValue_one: '{{count}} item updated'
        })
}

function noteLines(note: BotItemNoteView, t: Translate): BotItemNoteLine[] {
  return note.run
    ? [botItemNoteRunLine(note.run, t)]
    : botItemNoteLines(note, t, { separateQuestions: true })
}

export function botItemsCardRows(note: BotItemNoteView, t: Translate): BotItemsCardRow[] {
  const rows: BotItemsCardRow[] = []
  let comments = 0
  for (const line of noteLines(note, t)) {
    if (line.kind === 'line') {
      for (const item of line.items) {
        rows.push({
          key: `${line.result.kind}:${item.uid}:${line.askPreview?.questionId ?? rows.length}`,
          item,
          result: line.result,
          ...(line.link ? { link: line.link.name } : {}),
          ...(line.detail ? { detail: line.detail } : {}),
          ...(line.askPreview ? { askPreview: line.askPreview } : {}),
          comments: []
        })
      }
      continue
    }
    const comment = {
      key: `comment:${line.item.uid}:${comments++}`,
      text: line.text,
      ...(line.images ? { images: line.images } : {})
    }
    const row = rows.find((r) => r.item.uid === line.item.uid && r.result.kind !== 'ask')
    if (row) {
      row.comments.push(comment)
    } else {
      rows.push({
        key: `comment:${line.item.uid}`,
        item: line.item,
        result: { kind: 'comment' },
        comments: [comment]
      })
    }
  }
  return rows
}

export type BotItemsCardChat = Omit<BotItemNoteLineChat, 'after'>

/** Who made the changes, when it isn't this chat's bot: another chat (openable), another agent, you. */
function botItemsCardActor(
  note: BotItemNoteView,
  t: Translate
): { label: string; chat?: BotItemsCardChat } | null {
  const { by } = note
  if (note.run || by === 'owner') {
    return { label: t('bots.items.chat.card.byYou', 'by you') }
  }
  if (by === 'bot') {
    return null
  }
  if (by === 'other-agent') {
    return { label: t('bots.items.chat.card.byAnotherAgent', 'by another agent') }
  }
  const name =
    typeof by === 'object' && by.home
      ? t('bots.items.homeChat', 'Home Chat')
      : (typeof by === 'object' && by.title) || t('bots.items.chat.anotherChat', 'Another chat')
  const label = t('bots.items.chat.card.inChat', 'in {{chat}}', { chat: name })
  return typeof by === 'object'
    ? { label, chat: { chatId: by.chatId, name, ...(by.home ? { home: true as const } : {}) } }
    : { label }
}

/** What happened to the item and where it stands: a comment or a link leaves its state as it was. */
function botItemsCardAct(row: BotItemsCardRow, status: string, t: Translate): string {
  if (row.result.kind === 'added') {
    return t('bots.items.chat.card.newStatus', 'New · {{status}}', { status })
  }
  if (row.result.kind === 'comment' && row.comments.length === 0) {
    return t('bots.items.chat.card.commented', 'Commented · {{status}}', { status })
  }
  if (row.result.kind === 'link') {
    return row.link
      ? t('bots.items.chat.card.linkedTo', 'Linked {{name}} · {{status}}', {
          name: row.link,
          status
        })
      : t('bots.items.chat.card.linked', 'Linked · {{status}}', { status })
  }
  return status
}

/** Another chat of this bot that made the note's changes, when it can be opened. */
export function botItemsCardChat(note: BotItemNoteView, t: Translate): BotItemsCardChat | null {
  return botItemsCardActor(note, t)?.chat ?? null
}

/** A row's state line: where the item ended ("New · " when the note made it), then whose it is and
 *  which chat changed it; `chat` when that chat can be opened. */
export function botItemsCardState(
  row: BotItemsCardRow,
  note: BotItemNoteView,
  t: Translate,
  options?: { omitChat?: boolean }
): { text: string; chat?: BotItemsCardChat } {
  const status = botItemStatusName(row.item.status, t)
  let text = botItemsCardAct(row, status, t)
  const ownerName = resolveBotItemOwnerName(note.owner)
  const actor = botItemsCardActor(note, t)
  const context = [
    ownerName ? t('bots.items.chat.card.forOwner', 'for {{name}}', { name: ownerName }) : null,
    options?.omitChat && actor?.chat ? null : actor?.label,
    row.detail
  ]
  for (const part of context) {
    if (part) {
      text = t('bots.items.chat.card.stateWith', '{{state}} · {{context}}', {
        state: text,
        context: part
      })
    }
  }
  return actor?.chat ? { text, chat: actor.chat } : { text }
}

/** A question card's heading, its item context (title when distinct from the question, and owning bot),
 *  and the originating chat when another of the bot's chats asked. */
export function botItemsCardFrom(
  row: BotItemsCardRow,
  note: BotItemNoteView,
  t: Translate
): {
  question: string
  itemTitle: string | null
  itemContext: string | null
  chat?: Omit<BotItemNoteLineChat, 'after'>
} {
  const title = row.item.title.trim()
  const question = row.askPreview?.question.trim() || title
  // With no question to show (or one matching the title), the item's title already is the card's heading.
  const itemTitle = title && title !== question ? title : null
  const ownerName = resolveBotItemOwnerName(note.owner)
  const actor = botItemsCardActor(note, t)
  const itemParts = [
    itemTitle,
    ownerName ? t('bots.items.chat.card.forOwner', 'for {{name}}', { name: ownerName }) : null
  ].filter(Boolean)
  const itemContext = itemParts.length > 0 ? itemParts.join(' · ') : null
  return actor?.chat
    ? { question, itemTitle, itemContext, chat: actor.chat }
    : { question, itemTitle, itemContext }
}
