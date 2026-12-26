// Shows an item's Needs you question as one card in the Feishu / Lark or Telegram chat a person
// started the item in, keeps that card current, and records a tap on it. What was posted is kept on
// the item (bot-item-chat-card-sql.ts), so an older card still closes and answers after a restart.
import { unwrapLocalLinks } from '#shared/markdown/unwrap-local-links'
import { botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import {
  botItemEventId,
  formatBotItemNumber,
  parseBotItemEventId
} from '#shared/bots/items/bot-items'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import {
  fitOptionMeanings,
  optionMeanings
} from '../../external-conversations/external-conversation-option-meanings'
import { BotItemError } from './bot-item-error'
import type { BotItemChatOrigin } from './bot-item-chat-card-sql'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

// Longer labels can be cut on a phone's button, so the card also lists them.
const BUTTON_CLIP_CHARS = 30
const TAP_REQUEST = 'item-card:'

export type BotItemChatCard = {
  /** Names the item and its question in a button, within Telegram's 64 bytes. */
  key: string
  title: string
  body: string
  /** The one-tap answers; none when only Orca can take the answer. */
  options: { label: string; recommended: boolean }[]
  closed?: { how: 'here' | 'orca' | 'gone' | 'open_in_orca'; label?: string }
}

export type BotItemCardTap = {
  key: string
  index: number
  /** The connected app that brought the tap, and its assistant. */
  account: string
  botId: string
  userId: string
  name?: string | null
  role: 'owner' | 'member'
}

type Link = Pick<
  ExternalConversationLink,
  'source' | 'externalId' | 'sessionId' | 'paneKey' | 'bot' | 'muted'
>
export type BotItemChatCardsDeps = {
  store: () => Promise<BotItemsRemote | null>
  bot: (id: string) => Pick<Bot, 'paused' | 'notifications'> | undefined
  linkOfChat: (botId: string, chatId: string) => Promise<Link | null | 'unavailable'>
  replyPending: (link: Link) => Promise<boolean>
  accountOf: (origin: BotItemChatOrigin) => string | null
  /** Posts the card, or rewrites the message `ref`; its message, or null when not connected. */
  put: (origin: BotItemChatOrigin, card: BotItemChatCard, ref?: string) => Promise<string | null>
  changed: (items: readonly BotItemRecord[]) => void
  sendOwedMail: () => void
}

const cardKey = (uid: string, ask: number): string => `${uid}~${ask}`

export function parseBotItemCardKey(key: string | undefined): { uid: string; ask: number } | null {
  const [, uid, ask] = /^([0-9a-f-]{36})~([1-9]\d{0,15})$/.exec(key ?? '') ?? []
  return uid && ask ? { uid, ask: Number(ask) } : null
}

function questionCard(item: BotItemRecord, ask: BotItemEventRecord): BotItemChatCard {
  const { body, decisions } = botItemQuestionShape(ask.data)
  const options = decisions.length === 1 && !decisions[0]!.multi ? decisions[0]!.replies : []
  const listed =
    options.length === 0 || options.some(({ label }) => label.length > BUTTON_CLIP_CHARS)
  const text = fitOptionMeanings((room) =>
    decisions
      .map(({ question, replies }) => {
        const meanings = optionMeanings(
          replies.map(({ label, detail }) => ({ label, description: detail })),
          room
        )
        const names = listed ? replies.map(({ label }) => `• ${label}`) : []
        return [question, ...(meanings.length > 0 ? meanings : names)].join('\n')
      })
      .join('\n\n')
  )
  return {
    key: cardKey(item.uid, ask.id),
    title: `${formatBotItemNumber(item.number)} ${item.title}`,
    body: unwrapLocalLinks(text || body),
    options
  }
}

export class BotItemChatCards {
  private readonly queues = new Map<string, Promise<void>>()
  /** Items whose card waits for a chat's reply to go out first, or for its app to come back. */
  private readonly waiting = new Map<string, Set<string>>()

  constructor(private readonly deps: BotItemChatCardsDeps) {}

  sync(uids: Iterable<string>): void {
    for (const uid of uids) {
      const run = (this.queues.get(uid) ?? Promise.resolve())
        .then(() => this.update(uid))
        .catch((error: unknown) => console.warn('[bots] item question card failed', error))
        .finally(() => this.queues.get(uid) === run && this.queues.delete(uid))
      this.queues.set(uid, run)
    }
  }

  /** The chat's running reply has gone out. */
  settled(externalId: string): void {
    const uids = this.waiting.get(externalId)
    this.waiting.delete(externalId)
    this.sync(uids ?? [])
  }

  /** Catches up after a restart, a reconnect or an unlinked chat. */
  refresh(): void {
    void this.deps
      .store()
      .then(async (store) => this.sync((await store?.chatCardUids()) ?? []))
      .catch((error: unknown) => console.warn('[bots] item question cards not read', error))
  }

  private async update(uid: string): Promise<void> {
    const store = await this.deps.store()
    const saved = await store?.itemChatCard(uid)
    if (!store || !saved) {
      return
    }
    const { origin, posted } = saved
    const { item, waitingAsk, ask, link, unknown } = await this.shownNow(store, uid, origin)
    if (!item || unknown) {
      return
    }
    if (ask && link) {
      if (posted?.open && posted.ask === ask.id) {
        return
      }
      // Listed before the check, so a reply that goes out during it still wakes this card.
      const waiting = this.waiting.get(origin.externalId) ?? new Set()
      this.waiting.set(origin.externalId, waiting.add(uid))
      if (await this.deps.replyPending(link)) {
        return
      }
      const card = questionCard(item, ask)
      const ref = posted?.open || posted?.ask === ask.id ? posted.ref : undefined
      const shown = await this.deps.put(origin, card, ref).catch((error: unknown) => {
        if (!ref || posted?.ask === ask.id) {
          throw error
        }
        // Lark refuses to edit an old message; a new question must still reach the chat.
        return this.deps.put(origin, card)
      })
      if (shown) {
        await store.setItemChatCard(uid, { ask: ask.id, ref: shown, open: true })
        this.waiting.get(origin.externalId)?.delete(uid)
      }
    } else if (posted?.open) {
      // Listed until it is closed, so a failed edit is tried again after the chat's next reply.
      const waiting = this.waiting.get(origin.externalId) ?? new Set()
      this.waiting.set(origin.externalId, waiting.add(uid))
      const [asked, ...later] = await store.events(uid, posted.ask - 1, 100)
      const unanswered = item.status === 'needs_you' || waitingAsk !== null
      const closed = unanswered ? ({ how: 'open_in_orca' } as const) : answerOf(asked, later)
      const card = asked && { ...questionCard(item, asked), options: [], closed }
      if (card && (await this.deps.put(origin, card, posted.ref))) {
        await store.setItemChatCard(uid, { ...posted, open: false })
        this.waiting.get(origin.externalId)?.delete(uid)
      }
    }
  }

  private async shownNow(store: BotItemsRemote, uid: string, origin: BotItemChatOrigin) {
    const rows = await store.viewRows([uid], true)
    const item = rows.items[0]
    const waitingAsk = parseBotItemEventId(rows.waitingAsks[uid] ?? '')
    const asked = item && (await askToShow(store, item, origin, rows.questions[uid], waitingAsk))
    const link = asked && (await this.deps.linkOfChat(origin.botId, origin.rootChatId))
    const there = link && link !== 'unavailable' && this.showsThere(origin, link) ? link : null
    return { item, waitingAsk, ask: there && asked, link: there, unknown: link === 'unavailable' }
  }

  private showsThere(origin: BotItemChatOrigin, link: Link): boolean {
    const bot = this.deps.bot(origin.botId)
    return (
      link.externalId === origin.externalId &&
      link.source === origin.source &&
      !link.muted &&
      link.bot?.kind === 'bot' &&
      link.bot.botId === origin.botId &&
      bot?.paused === false &&
      bot.notifications.needsPermission
    )
  }

  /** Records a tap as the owner's or an invited person's answer, once; the answer, or null when the
   *  question is no longer open or not this app's. */
  async answer(tap: BotItemCardTap): Promise<string | null> {
    const target = parseBotItemCardKey(tap.key)
    const store = target && (await this.deps.store())
    const origin = (await store?.itemChatCard(target!.uid))?.origin
    if (!store || origin?.botId !== tap.botId || this.deps.accountOf(origin) !== tap.account) {
      return null
    }
    // The card may outlive its chat or its item's owner, so a tap counts only where it would show now.
    const { item, ask } = await this.shownNow(store, target.uid, origin)
    const { decisions } = botItemQuestionShape(ask?.id === target.ask ? ask.data : {})
    const reply = decisions.length === 1 && !decisions[0]!.multi && decisions[0]!.replies[tap.index]
    if (!reply || !item) {
      return null
    }
    const person = {
      accountId: `${origin.source}:${tap.userId}`,
      name: tap.name?.trim() || 'Teammate'
    }
    try {
      const { unchanged } = await store.ownerComment(
        target.uid,
        reply.label,
        tap.role === 'owner' ? { kind: 'owner' } : { kind: 'owner', person },
        [],
        Date.now(),
        `${TAP_REQUEST}${tap.key}`,
        target.ask
      )
      this.deps.changed([item])
      this.deps.sendOwedMail()
      return unchanged ? null : reply.label
    } catch (error) {
      if (!(error instanceof BotItemError)) {
        throw error
      }
      this.sync([target.uid])
      return null
    }
  }
}

/** The question the item waits on, when the chat it started in asked it: a later comment that asks
 *  nothing leaves the ask before it. */
async function askToShow(
  store: BotItemsRemote,
  item: BotItemRecord,
  { botId, rootChatId }: BotItemChatOrigin,
  latest: BotItemEventRecord | undefined,
  waitingAsk: number | null
): Promise<BotItemEventRecord | null> {
  if (
    item.status !== 'needs_you' ||
    item.ownerBotId !== botId ||
    item.chatId !== rootChatId ||
    item.assigneeKind !== null ||
    !latest ||
    latest.data.suppressSlackOriginCard === true
  ) {
    return null
  }
  const asks = waitingAsk === null || botItemQuestionShape(latest.data).decisions.length > 0
  const ask = asks ? latest : (await store.events(item.uid, waitingAsk - 1, 1))[0]
  const by = ask?.actor
  return by?.kind === 'bot' &&
    by.botId === botId &&
    by.chatId === rootChatId &&
    ask!.data.suppressSlackOriginCard !== true
    ? ask!
    : null
}

/** How a question was answered. Words typed in Orca stay there: only an option's label is repeated. */
function answerOf(
  asked: BotItemEventRecord | undefined,
  later: readonly BotItemEventRecord[]
): NonNullable<BotItemChatCard['closed']> {
  const answer = later.find(
    ({ kind, data }) => kind === 'commented' && asked && data.answers === botItemEventId(asked.id)
  )?.data
  if (!asked || !answer) {
    return { how: 'gone' }
  }
  const { decisions } = botItemQuestionShape(asked.data)
  const picked =
    decisions.length === 1 && decisions[0]!.replies.find((r) => r.label === answer.text)
  return {
    how: String(answer.requestId).startsWith(TAP_REQUEST) ? 'here' : 'orca',
    ...(picked ? { label: picked.label } : {})
  }
}

let installed: BotItemChatCards | null = null
export const installBotItemChatCards = (cards: BotItemChatCards | null): void =>
  void (installed = cards)
export const botItemChatCards = (): BotItemChatCards | null => installed
