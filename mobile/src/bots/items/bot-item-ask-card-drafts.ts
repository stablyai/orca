import {
  botItemHostWaitingAsk,
  botItemQuestionPairing
} from '../../../../src/shared/bots/items/bot-item-question-answers'
import {
  parseBotItemEventId,
  type BotItem,
  type BotItemEvent
} from '../../../../src/shared/bots/items/bot-items'
import type { MobileNativeChatAskDraft } from '../../session/native-chat/input/prompts/use-mobile-native-chat-ask-answers'

// Each item's unsent answer card, for this app session: leaving the item and opening it again shows
// the picks and typed words as they were. One per item, for the ask it answers: it goes when the
// host's read names a newer ask or the item closes, and a newer ask's card takes its place.
// An open item page reads the host for its own card; the bot's item list reads every item's state,
// so a card whose item closed or shows a newer structured ask goes with the next list read.
// Lists omit waitingAsk. Other answers wait for the item page to confirm, and cards of deleted
// items, items beyond the Closed pages read or on a removed host can stay until the app closes.
// Each is one entry per item ever typed into (about 1 KiB), in memory for this app session only.
// The clock counts what the phone saw in order, not the host's: a slow page read that still shows
// the ask waiting re-stamps its card, so a list read asked before that can't drop it.
// Cards are held by the bot on its host, then by item, so a list read of a bot holding no card
// looks at none of its rows, however many cards other bots hold.
type Draft = {
  askId: string
  questions: Readonly<Record<string, MobileNativeChatAskDraft>>
  /** When the card was last saved or shown waiting, so a list read asked earlier can't drop it. */
  at: number
}
const drafts = new Map<string, Map<string, Draft>>()
let clock = 0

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

const ASK_SCOPE = 'bot-item-ask:'
// The phone can dictate into one card at a time, even one with no saved answers.
let answering:
  | {
      itemKey: string
      bot: string
      uid: string
      at: number
      askId: string
      card: string
      token: symbol
      insert: (text: string) => boolean
    }
  | undefined

export function botItemAskScopePrefix(itemKey: string, askId: string): string {
  return `${ASK_SCOPE}${itemKey}\0${askId}`
}

export function captureBotItemAnswer(scope: string, insert: (text: string) => boolean) {
  answering = undefined
  if (!scope.startsWith(ASK_SCOPE)) {
    return undefined
  }
  // The item key contains NULs. Its suffix is the ask ID, the card ID and a numeric question key.
  const cardAt = scope.lastIndexOf('\0')
  const askAt = scope.lastIndexOf('\0', cardAt - 1)
  const itemKey = scope.slice(ASK_SCOPE.length, askAt)
  const askId = scope.slice(askAt + 1, cardAt)
  const card = scope.slice(cardAt + 1, scope.lastIndexOf(':'))
  const token = Symbol()
  answering = { itemKey, askId, card, ...splitItemKey(itemKey), at: ++clock, token, insert }
  return {
    uid: answering.uid,
    release: () => {
      if (answering?.token === token) {
        answering = undefined
      }
    },
    insert: (text: string) => {
      if (answering?.token !== token) {
        return false
      }
      const apply = answering.insert
      answering = undefined
      return apply(text)
    }
  }
}

// Back alone keeps the writer. Another card for that item takes over even before its first edit.
export function claimBotItemAskCard(itemKey: string, askId: string, card: string): void {
  if (answering?.itemKey === itemKey) {
    if (answering.askId !== askId || answering.card !== card) {
      answering = undefined
    } else {
      answering.at = ++clock
    }
  }
}

function dropDraft(itemKey: string): void {
  const { bot, uid } = splitItemKey(itemKey)
  const cards = drafts.get(bot)
  if (cards?.delete(uid) && cards.size === 0) {
    drafts.delete(bot)
  }
}

/** Taken before a list read is asked: cards saved after it are newer than what the read says. */
export function botItemAskCardDraftsClock(): number {
  return clock
}

/** The card's answers for `askId` on the item `itemKey` names on its host. */
export function readBotItemAskCardDraft(
  itemKey: string,
  askId: string
): Readonly<Record<string, MobileNativeChatAskDraft>> | undefined {
  const draft = findDraft(itemKey)
  return draft?.askId === askId ? draft.questions : undefined
}

/** Keeps the whole card as it stands, so a line left untouched since a failed Send stays too. */
export function saveBotItemAskCardDraft(
  itemKey: string,
  askId: string,
  card: string,
  questions: Readonly<Record<string, MobileNativeChatAskDraft>>
): void {
  claimBotItemAskCard(itemKey, askId, card)
  const kept = Object.fromEntries(
    Object.entries(questions).filter(([, { picks, other }]) => picks.length > 0 || other)
  )
  if (Object.keys(kept).length === 0) {
    dropDraft(itemKey)
    return
  }
  const { bot, uid } = splitItemKey(itemKey)
  let cards = drafts.get(bot)
  if (!cards) {
    cards = new Map()
    drafts.set(bot, cards)
  }
  cards.set(uid, { askId, questions: kept, at: ++clock })
}

function newerAsk(named: string, held: string): boolean {
  return (parseBotItemEventId(named) ?? 0) > (parseBotItemEventId(held) ?? 0)
}

/** Drops the item's card once the host's read shows its ask over: the item closed, the read names
 *  a newer ask, or it names none and the loaded events hold the ask with no line still waiting.
 *  An ask whose event isn't loaded yet (older history still reading) keeps its card, and so does
 *  one newer than the ask an older item read still names (a read split across two moments). */
export function retireBotItemAskCardDraft(
  itemKey: string,
  item: BotItem,
  events: readonly BotItemEvent[]
): void {
  const draft = findDraft(itemKey)
  const writer = answering?.itemKey === itemKey ? answering : undefined
  if (!draft && !writer) {
    return
  }
  const named = botItemHostWaitingAsk(item)
  const closed = item.status === 'done' || item.status === 'canceled'
  const questions =
    !closed && named === null ? botItemQuestionPairing(item, events).questions : null
  const stillWaiting = (entry: Pick<Draft, 'askId' | 'at'>) => {
    if (
      closed ||
      (named !== null
        ? newerAsk(named, entry.askId)
        : questions?.get(entry.askId)?.waiting === false)
    ) {
      return false
    }
    // Still waiting, on a page open now: a list read asked before this one can't drop it.
    entry.at = ++clock
    return true
  }
  if (writer && !stillWaiting(writer)) {
    answering = undefined
  }
  if (draft && !stillWaiting(draft)) {
    dropDraft(itemKey)
  }
}

function listEndsAsk(
  item: Pick<BotItem, 'status' | 'question'>,
  entry: Pick<Draft, 'askId' | 'at'>,
  askedAt: number
): boolean {
  // A later structured ask supersedes this one even if the draft changed during the read.
  if (item.status === 'needs_you' && item.question?.decisions?.length) {
    return newerAsk(item.question.eventId, entry.askId)
  }
  return entry.at <= askedAt && (item.status === 'done' || item.status === 'canceled')
}

export function retireListedBotItemAskCardDrafts(
  hostKey: string,
  botId: string,
  items: readonly Pick<BotItem, 'uid' | 'status' | 'question'>[],
  askedAt: number
): void {
  const bot = botCardsKey(hostKey, botId)
  const cards = drafts.get(bot)
  if (!cards && answering?.bot !== bot) {
    return
  }
  for (const item of items) {
    if (
      answering?.bot === bot &&
      answering.uid === item.uid &&
      listEndsAsk(item, answering, askedAt)
    ) {
      answering = undefined
    }
    const draft = cards?.get(item.uid)
    if (cards && draft && listEndsAsk(item, draft, askedAt)) {
      cards.delete(item.uid)
      if (cards.size === 0) {
        drafts.delete(bot)
        if (answering?.bot !== bot) {
          return
        }
      }
    }
  }
}
