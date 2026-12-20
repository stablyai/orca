// An item note as an Items card: one row per item with what happened to it, asks as their own rows, and
// the owner's comments quoted under their item's row. The words still come from the shared note lines.
import type {
  BotItemNoteItem,
  BotItemNoteView
} from '../../../../../../src/shared/bots/bot-item-note'
import {
  botItemNoteLines,
  botItemNoteRunLine,
  type BotItemNoteAskPreview,
  type BotItemNoteLine,
  type BotItemNoteLineChat
} from '../../../../../../src/shared/bots/bot-item-note-lines'
import type { BotItemNoteLineResult } from '../../../../../../src/shared/bots/bot-item-note-acts'
import { botItemStatusName } from '../../../../../../src/shared/bots/bot-item-status-name'
import type { BotItemCommentImage } from '../../../../../../src/shared/bots/bot-items'
import type { Translate } from '../../../../i18n/mobile-i18n'

/** `key`: its place among the note's comments, which a note never reorders. */
export type BotItemsCardComment = { key: string; text: string; images?: BotItemCommentImage[] }

export type BotItemsCardRow = {
  key: string
  item: BotItemNoteItem
  result: BotItemNoteLineResult
  /** The owner's closing note, or a folded run's first → last. */
  detail?: string
  askPreview?: BotItemNoteAskPreview
  comments: BotItemsCardComment[]
}

/** Rows a card shows before "N more"; asks always show. */
export const BOT_ITEMS_CARD_ROWS_SHOWN = 3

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

/** Who made the changes, when it isn't this chat's bot: another chat (openable), another agent, you. */
export function botItemsCardActor(
  note: BotItemNoteView,
  t: Translate
): { label: string; chat?: Omit<BotItemNoteLineChat, 'after'> } | null {
  const { by } = note
  if (note.run || by === 'owner') {
    return { label: t('bots.items.chat.card.byYou', 'by you') }
  }
  if (by === 'bot') {
    return null
  }
  const name =
    by === 'other-agent'
      ? t('bots.items.chat.anotherAgent', 'Another agent')
      : typeof by === 'object' && by.home
        ? t('bots.items.homeChat', 'Home Chat')
        : (typeof by === 'object' && by.title) || t('bots.items.chat.anotherChat', 'Another chat')
  const label = t('bots.items.chat.card.byChat', 'by {{chat}}', { chat: name })
  return typeof by === 'object'
    ? { label, chat: { chatId: by.chatId, name, ...(by.home ? { home: true as const } : {}) } }
    : { label }
}

/** The header's right side when the bot made the changes: how many items, or that it needs you. */
export function botItemsCardCount(rows: readonly BotItemsCardRow[], t: Translate): string {
  if (rows.every((row) => row.result.kind === 'ask')) {
    return t('bots.items.chat.card.needsYou', 'Needs you')
  }
  const count = new Set(rows.map((row) => row.item.uid)).size
  return t('bots.items.chat.card.changed', '{{count}} changed', { count })
}

/** What happened, in the row's value column. */
export function botItemsCardResult(result: BotItemNoteLineResult, t: Translate): string {
  switch (result.kind) {
    case 'move':
      return t('bots.items.chat.card.movedTo', '→ {{status}}', {
        status: botItemStatusName(result.to, t)
      })
    case 'added':
      return t('bots.items.chat.card.added', 'Added')
    case 'done':
      return t('bots.items.chat.card.done', 'Done')
    case 'canceled':
      return t('bots.items.chat.card.canceled', 'Canceled')
    case 'comment':
      return t('bots.items.chat.card.commented', 'Commented')
    case 'update':
      return t('bots.items.chat.card.updated', 'Updated')
    case 'link':
      return t('bots.items.chat.card.linked', 'Linked')
    case 'changed':
      return t('bots.items.chat.card.changedStatus', 'Changed')
    case 'ask':
      return t('bots.items.chat.card.needsYou', 'Needs you')
  }
}

/** A row's spoken name: the item, where it is now, and what happened, saying a status once. */
export function botItemsCardRowLabel(row: BotItemsCardRow, t: Translate): string {
  const { result } = row
  const saysStatus = ['ask', 'done', 'canceled', 'move'].includes(result.kind)
  return [
    row.item.title,
    saysStatus ? null : botItemStatusName(row.item.status, t),
    result.kind === 'move'
      ? t('bots.items.chat.card.movedToLabel', 'Moved to {{status}}', {
          status: botItemStatusName(result.to, t)
        })
      : botItemsCardResult(result, t),
    row.askPreview?.question,
    row.detail
  ]
    .filter(Boolean)
    .join(', ')
}
