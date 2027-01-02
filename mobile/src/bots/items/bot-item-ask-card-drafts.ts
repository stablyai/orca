import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import * as z from 'zod'
import {
  botItemHostWaitingAsk,
  botItemQuestionPairing
} from '#shared/bots/items/bot-item-question-answers'
import {
  BOT_ITEM_OPEN_STATUSES,
  isOpenBotItemStatus,
  parseBotItemEventId,
  type BotItem,
  type BotItemEvent,
  type BotItemStatus
} from '#shared/bots/items/bot-items'
import {
  botItemReplyTargetKey,
  sessionBotItemReplyTargets
} from '#shared/bots/items/bot-item-reply-target'
import { stripHiddenCharactersFromEdit } from '#shared/text/prompt-hidden-characters'
import {
  insertDictationText,
  type MobileDictationAnchor
} from '../../dictation/mobile-dictation-text-insertion'
import {
  readDurableDraftFields,
  releaseDurableDraftFieldSlot,
  subscribeDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import { pairedHostIdOfBotsKey } from '../core/host-bots-read'
import {
  ASK_OTHER_PICK,
  type AskAnswerEditor,
  type MobileNativeChatAskDraft
} from '../../session/native-chat/input/prompts/use-mobile-native-chat-ask-answers'

// Each item's unsent answer card: leaving the item, or closing the app, and opening it again shows
// the picks and typed words as they were. One per item, for the ask it answers: it goes when the
// host's read names a newer ask or the item closes, and a newer ask's card takes its place.
// An open item page reads the host for its own card; the bot's item list reads every item's state,
// so a card whose item closed elsewhere after you left it goes with the next list read. No count
// cap: a card can only drop on the host's word, so an open item's unsent words are never lost, and
// what stays is one card per item still open when last read.
// Unfiltered first-page list reads also retire off-page cards absent from the complete open set,
// plus replaced Needs you cards with no unsent words to rescue; open non-Needs-you items stay.
// Each is one entry per item ever typed into (about 1 KiB), with a saved row that goes when it does.
// The clock counts what the phone saw in order, not the host's: a slow page read that still shows
// the ask waiting re-stamps its card, so a list read asked before that can't drop it.
// Cards are held by the bot on its host, then by item, so a list read of a bot holding no card
// looks at none of its rows, however many cards other bots hold.
type Draft = {
  recording?: { owner: symbol; question: string; editors: Set<AskAnswerEditor> }
  askId: string
  questions: Readonly<Record<string, MobileNativeChatAskDraft>>
  /** They went out as a comment, which keeps their words from then on. */
  sent?: boolean
  /** When the card was last saved or shown waiting, so a list read asked earlier can't drop it. */
  at: number
}
const drafts = new Map<string, Map<string, Draft>>()
/** Cards on an open item page, whose own read gives their words back as it drops them. */
const onPage = new Set<string>()
const absentCardsOnce = new Map<string, Set<string>>()
const latestCardReadSeq = new Map<string, number>()
let clock = 0
let listReadSeq = 0

function botCardsKey(hostKey: string, botId: string): string {
  return `${hostKey}\0${botId}`
}

/** The key of an item's card: the item on its host, as two hosts can hold the same ids. */
export function botItemAskCardKey(hostKey: string, botId: string, uid: string): string {
  return `${botCardsKey(hostKey, botId)}\0${uid}`
}

/** The bot's part and the item's uid of a `botItemAskCardKey` (a uid holds no NUL). */
function splitItemKey(itemKey: string): { bot: string; uid: string } {
  const at = itemKey.lastIndexOf('\0')
  return { bot: itemKey.slice(0, at), uid: itemKey.slice(at + 1) }
}

function findDraft(itemKey: string): Draft | undefined {
  const { bot, uid } = splitItemKey(itemKey)
  return drafts.get(bot)?.get(uid)
}

function dropDraft(itemKey: string): void {
  const { bot, uid } = splitItemKey(itemKey)
  clearAbsentOnRead(absentCardsOnce, bot, uid)
  const cards = drafts.get(bot)
  if (cards?.delete(uid) && cards.size === 0) {
    drafts.delete(bot)
    latestCardReadSeq.delete(bot)
  }
  saveCard(itemKey, '')
  if (!onPage.has(itemKey)) {
    releaseDurableDraftFieldSlot(cardRow(itemKey))
  }
}

const savedCardSchema = z.object({
  askId: z.string(),
  questions: z.record(z.string(), z.object({ picks: z.array(z.number()), other: z.string() })),
  sent: z.boolean().optional()
})

const cardRow = (itemKey: string): string =>
  durableDraftRowKey(pairedHostIdOfBotsKey(itemKey) ?? '', 'itemAnswerCard', '', itemKey)

const cardOf = ({ askId, questions, sent }: Draft): string =>
  Object.keys(questions).length > 0 ? JSON.stringify({ askId, questions, sent }) : ''

function saveCard(itemKey: string, card: string): void {
  updateDurableDraftField(cardRow(itemKey), 'card', card)
}

/** The saved card where it isn't the one held here: from an earlier run, or since changed or answered by another page. */
function movedCard(itemKey: string): string | null {
  const { card = '' } = readDurableDraftFields(cardRow(itemKey))
  const held = findDraft(itemKey)
  return held?.recording || card === (held ? cardOf(held) : '') ? null : card
}

/** Reads the item's card as an earlier run of the app left it; changes once it is there to draw. */
export function useSavedBotItemAskCard(itemKey: string): number {
  const [restored, setRestored] = useState(0)
  // Not the card itself, which would draw the page again at every key press.
  const moved = useSyncExternalStore(
    useCallback((onChange) => subscribeDurableDraftFields(cardRow(itemKey), onChange), [itemKey]),
    () => movedCard(itemKey) !== null
  )
  useEffect(() => {
    const { bot, uid } = splitItemKey(itemKey)
    clearAbsentOnRead(absentCardsOnce, bot, uid)
    onPage.add(itemKey)
    return () => {
      onPage.delete(itemKey)
      releaseDurableDraftFieldSlot(cardRow(itemKey))
    }
  }, [itemKey])
  useEffect(() => {
    const card = moved ? movedCard(itemKey) : null
    if (card === null) {
      return
    }
    const saved = card ? savedCardSchema.safeParse(JSON.parse(card)) : null
    if (saved?.success) {
      keepDraft(itemKey, { ...saved.data, at: ++clock })
    } else {
      dropDraft(itemKey)
    }
    setRestored((count) => count + 1)
  }, [itemKey, moved])
  return restored
}

/** Taken before a list read is asked: cards saved after it are newer than what the read says. */
export function botItemAskCardDraftsClock(): number {
  return clock
}

/** Monotonic id taken before a list read is sent so late replies older than a newer read drop. */
export function nextBotItemListReadSeq(): number {
  return ++listReadSeq
}

/** Advances the shared read-order clock for sibling item draft stores. */
export function bumpBotItemDraftClock(): number {
  return ++clock
}

export function isBotItemAskCardOnPage(itemKey: string): boolean {
  return onPage.has(itemKey)
}

/** The card's answers for `askId` on the item `itemKey` names on its host. */
export function readBotItemAskCardDraft(
  itemKey: string,
  askId: string
): Readonly<Record<string, MobileNativeChatAskDraft>> | undefined {
  const draft = findDraft(itemKey)
  return draft?.askId === askId ? draft.questions : undefined
}

export function botItemAnswerEditors(itemKey: string, askId: string) {
  const draft = findDraft(itemKey)
  return draft?.askId === askId ? draft.recording?.editors : undefined
}

/** Keeps the whole card as it stands, so a line left untouched since a failed Send stays too. */
export function saveBotItemAskCardDraft(
  itemKey: string,
  askId: string,
  questions: Readonly<Record<string, MobileNativeChatAskDraft>>,
  owner?: symbol
): void {
  const kept = Object.fromEntries(
    Object.entries(questions).filter(([, { picks, other }]) => picks.length > 0 || other)
  )
  const current = findDraft(itemKey)
  if (owner && current?.askId === askId && current.recording?.owner === owner) {
    keepDraft(itemKey, Object.assign(current, { questions: kept, sent: false, at: ++clock }))
    return
  }
  if (Object.keys(kept).length === 0) {
    dropDraft(itemKey)
    return
  }
  keepDraft(itemKey, { askId, questions: kept, at: ++clock })
}

function keepDraft(itemKey: string, draft: Draft): void {
  const { bot, uid } = splitItemKey(itemKey)
  clearAbsentOnRead(absentCardsOnce, bot, uid)
  let cards = drafts.get(bot)
  if (!cards) {
    cards = new Map()
    drafts.set(bot, cards)
  }
  cards.set(uid, draft)
  saveCard(itemKey, cardOf(draft))
}

/** The card's answers went out as a comment. */
export function markBotItemAskCardSent(itemKey: string, askId: string): void {
  const draft = findDraft(itemKey)
  if (draft?.askId === askId) {
    keepDraft(itemKey, Object.assign(draft, { sent: true }))
  }
}

/** Words typed under a picked Other…, or where typing is the only answer, and never sent. */
function unsentWords({ questions, sent }: Draft): string {
  return sent
    ? ''
    : Object.values(questions)
        .filter(({ picks }) => picks.length === 0 || picks.includes(ASK_OTHER_PICK))
        .map(({ other }) => other.trim())
        .filter(Boolean)
        .join('\n')
}

/** Whether the item's card still holds unsent words for an ask other than `askId`. */
export function hasBotItemAnswerWordsFromBefore(itemKey: string, askId: string): boolean {
  const draft = findDraft(itemKey)
  return draft !== undefined && draft.askId !== askId && unsentWords(draft) !== ''
}

// Reserve even a blank answer. Editing another copy replaces the draft, and closing the ask retires it.
export function captureBotItemAnswer(
  itemKey: string,
  askId: string,
  question: string,
  anchor: MobileDictationAnchor | null,
  owner: symbol
) {
  const current = findDraft(itemKey)
  if (current && current.askId !== askId) {
    return { insert: () => false }
  }
  const held: Draft = {
    askId,
    questions: current?.questions ?? {},
    at: ++clock,
    recording: { owner, question, editors: new Set() }
  }
  keepDraft(itemKey, held)
  return {
    insert(text: string): boolean {
      if (findDraft(itemKey) !== held || !held.recording) {
        return false
      }
      const insert = (current: string) =>
        stripHiddenCharactersFromEdit(current, insertDictationText(current, text, anchor).text).text
      const { editors } = held.recording
      const [shown] = editors
      if (shown) {
        return editors.size === 1 && shown(question, insert)
      }
      const before = held.questions[question] ?? { picks: [], other: '' }
      saveBotItemAskCardDraft(itemKey, askId, {
        ...held.questions,
        [question]: { ...before, other: insert(before.other) }
      })
      return true
    },
    release() {
      held.recording = undefined
      if (findDraft(itemKey) === held && Object.keys(held.questions).length === 0) {
        dropDraft(itemKey)
      }
    }
  }
}

/** Drops the item's card once the host's read shows its ask over: the item closed, the read names
 *  a newer ask, or it names none and the loaded events hold the ask with no line still waiting.
 *  An ask whose event isn't loaded yet (older history still reading) keeps its card, and so does
 *  one newer than the ask an older item read still names (a read split across two moments).
 *  Returns the dropped card's unsent words; `replaced`: a newer ask took its place. */
export function retireBotItemAskCardDraft(
  itemKey: string,
  item: BotItem,
  events: readonly BotItemEvent[],
  ask: { askId: string; open: readonly number[] } | null
): { words: string; replaced: boolean } | null {
  const draft = findDraft(itemKey)
  if (!draft) {
    return null
  }
  if (
    draft.recording !== undefined &&
    ask?.askId === draft.askId &&
    !ask.open.includes(Number(draft.recording.question))
  ) {
    draft.recording = undefined
  }
  const named = botItemHostWaitingAsk(item)
  const closed = item.status === 'done' || item.status === 'canceled'
  const replaced =
    !closed &&
    named !== null &&
    (parseBotItemEventId(named) ?? 0) > (parseBotItemEventId(draft.askId) ?? 0)
  const answered =
    named === null &&
    botItemQuestionPairing(item, events).questions.get(draft.askId)?.waiting === false
  if (closed || replaced || answered) {
    const words = unsentWords(draft)
    dropDraft(itemKey)
    return words ? { words, replaced } : null
  }
  // Still waiting, on a page open now: a list read asked before this one can't drop it.
  draft.at = ++clock
  return null
}

export type ListedBotItem = Pick<BotItem, 'uid' | 'status'> & Partial<Pick<BotItem, 'question'>>

type BotItemListRetireReason = 'closed' | 'absent' | 'replaced' | null

/** Ignores list replies older than the newest sequence already applied for `bot`. */
export function acceptBotItemListReadSeq(
  latestReadSeq: Map<string, number>,
  bot: string,
  readSeq?: number
): boolean {
  if (readSeq === undefined) {
    return true
  }
  const latest = latestReadSeq.get(bot)
  if (latest !== undefined && readSeq <= latest) {
    return false
  }
  latestReadSeq.set(bot, readSeq)
  return true
}

/** Tracks keys missing from one `openComplete` read; returns true on the 2nd consecutive miss. */
export function confirmAbsentOnRead(
  absentOnce: Map<string, Set<string>>,
  bot: string,
  key: string
): boolean {
  const seen = absentOnce.get(bot)
  if (seen?.delete(key)) {
    if (seen.size === 0) {
      absentOnce.delete(bot)
    }
    return true
  }
  const next = seen ?? new Set<string>()
  next.add(key)
  absentOnce.set(bot, next)
  return false
}

export function clearAbsentOnRead(
  absentOnce: Map<string, Set<string>>,
  bot: string,
  key?: string
): void {
  if (key === undefined) {
    absentOnce.delete(bot)
    return
  }
  const seen = absentOnce.get(bot)
  if (seen?.delete(key) && seen.size === 0) {
    absentOnce.delete(bot)
  }
}

/** Classifies an item's ask from one list read; pass `counts` only on unscoped first pages. */
export function botItemListRetirer(
  items: readonly ListedBotItem[],
  counts?: Partial<Record<BotItemStatus, number>>
): {
  openComplete: boolean
  classify: (uid: string, askId: string) => BotItemListRetireReason
} {
  const byUid = new Map<string, ListedBotItem>()
  for (const item of items) {
    byUid.set(item.uid, item)
  }
  // Empty `{}` can be BotItemsListReadSchema's `.catch({})` fallback; fail closed unless non-empty.
  const validCounts =
    counts !== undefined &&
    Object.keys(counts).length > 0 &&
    Object.values(counts).every(
      (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
    )
  let returnedOpen = 0
  if (validCounts) {
    for (const item of byUid.values()) {
      if (isOpenBotItemStatus(item.status)) {
        returnedOpen += 1
      }
    }
  }
  const openComplete =
    validCounts &&
    returnedOpen ===
      BOT_ITEM_OPEN_STATUSES.reduce((total, status) => total + (counts[status] ?? 0), 0)
  return {
    openComplete,
    classify: (uid, askId) => {
      const item = byUid.get(uid)
      if (!item) {
        return openComplete ? 'absent' : null
      }
      if (item.status === 'done' || item.status === 'canceled') {
        return 'closed'
      }
      const question = item.status === 'needs_you' ? item.question : null
      if (!question || !question.decisions?.length) {
        return null
      }
      const nextId = parseBotItemEventId(question.eventId)
      const draftId = parseBotItemEventId(askId)
      return nextId !== null && draftId !== null && nextId > draftId ? 'replaced' : null
    }
  }
}

/** Retires off-page cards closed, absent across two open reads, or replaced without words. */
export function retireClosedBotItemAskCardDrafts(
  hostKey: string,
  botId: string,
  items: readonly ListedBotItem[],
  askedAt: number,
  counts?: Partial<Record<BotItemStatus, number>>,
  readSeq?: number
): void {
  const bot = botCardsKey(hostKey, botId)
  const cards = drafts.get(bot)
  if (!cards) {
    clearAbsentOnRead(absentCardsOnce, bot)
    latestCardReadSeq.delete(bot)
    return
  }
  if (!acceptBotItemListReadSeq(latestCardReadSeq, bot, readSeq)) {
    return
  }
  const { openComplete, classify } = botItemListRetirer(items, counts)
  if (!openComplete) {
    clearAbsentOnRead(absentCardsOnce, bot)
  }
  for (const [uid, draft] of cards) {
    const itemKey = botItemAskCardKey(hostKey, botId, uid)
    if (draft.at > askedAt || draft.recording !== undefined || onPage.has(itemKey)) {
      clearAbsentOnRead(absentCardsOnce, bot, uid)
      continue
    }
    const reason = classify(uid, draft.askId)
    if (reason === 'absent') {
      if (confirmAbsentOnRead(absentCardsOnce, bot, uid)) {
        dropDraft(itemKey)
        sessionBotItemReplyTargets.write(botItemReplyTargetKey(itemKey), '')
      }
      continue
    }
    clearAbsentOnRead(absentCardsOnce, bot, uid)
    if (reason === 'closed' || (reason === 'replaced' && unsentWords(draft) === '')) {
      dropDraft(itemKey)
      if (reason === 'closed') {
        sessionBotItemReplyTargets.write(botItemReplyTargetKey(itemKey), '')
      }
    }
  }
}
