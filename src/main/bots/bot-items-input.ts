// What item writes take and give back, and the bounds every write is held to.
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BOT_ITEM_LIMITS,
  botItemCommentImages,
  type BotItemActor,
  type BotItemCommentImage,
  type BotItemLinkKind,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import {
  BotItemAskSchema,
  botItemAskOf,
  botItemAskText,
  type BotItemAsk
} from '../../shared/bots/bot-item-ask'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { BotItemError } from './bot-item-error'
import type { BotItemMadeBy, BotItemRecord, BotItemSource } from './bot-items-schema'
import type { BotItemSlackOrigin } from './bot-item-slack-origin'

/** A bot writing from one of its own chats; the author is always the caller's bot. */
export type BotItemBotActor = Extract<BotItemActor, { kind: 'bot' }>

export type BotItemOwnerActor = Extract<BotItemActor, { kind: 'owner' }>

export type BotItemLinkInput = { kind: BotItemLinkKind; ref: string }

export type BotItemCloseOptions = {
  force?: boolean
  reason?: string
  checkedLinks?: readonly string[]
}

type CloseForceArgs = { to: 'done' | 'canceled'; note?: string; reason?: string; force?: boolean }

export function assertBotItemCloseForceArgs({ to, note, reason, force }: CloseForceArgs): void {
  if (to === 'canceled' && !reason?.trim()) {
    throw new BotItemError('invalid_argument', "Canceling needs a reason: --reason '...'")
  }
  if (to === 'done' && reason !== undefined && !force) {
    throw new BotItemError('invalid_argument', '--reason goes with --force; otherwise use --note.')
  }
  if (to === 'done' && force && !reason?.trim() && !note?.trim()) {
    throw new BotItemError(
      'invalid_argument',
      "Closing with --force needs a reason: --force --reason '...'"
    )
  }
}

export function resolveBotItemCloseFields({ to, note, reason, force }: CloseForceArgs): {
  closeNote: string | null
  forceReason?: string
} {
  const closeNote =
    to === 'canceled' ? (reason ?? note ?? null) : ((note?.trim() ? note : reason) ?? null)
  const forceReason =
    to === 'done' && force && reason?.trim() && note?.trim() && reason.trim() !== note.trim()
      ? reason
      : undefined
  return { closeNote, ...(forceReason ? { forceReason } : {}) }
}

export function prepareBotItemClose(
  to: 'done' | 'canceled',
  note: string | undefined,
  options?: BotItemCloseOptions
): { closeNote: string | null; forceReason?: string } {
  assertBotItemText('note', note)
  assertBotItemText('note', options?.reason)
  assertBotItemCloseForceArgs({
    to,
    note: to === 'done' ? note : undefined,
    reason: to === 'canceled' ? note : options?.reason,
    force: options?.force
  })
  return resolveBotItemCloseFields({ to, note, reason: options?.reason, force: options?.force })
}

/** Refuses a guarded close if a brand-new link arrived while the host checked PR/worker state. */
export function assertCheckedLinksUnchanged(
  item: Pick<BotItemRecord, 'number'>,
  currentLinks: readonly BotItemLinkInput[],
  checkedLinks: readonly string[] | undefined
): void {
  if (!checkedLinks) {
    return
  }
  const seen = new Set(checkedLinks)
  if (currentLinks.some((link) => !seen.has(linkWords(link)))) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} gained new links while checking open work. Run the command again.`
    )
  }
}

export type BotItemAddInput = {
  ownerBotId: string
  chatId: string
  source: BotItemSource
  /** `--for`/`--chat`: chosen before its request mail, which carries it. */
  uid?: string
  /** Made by another bot, or another chat of this one, through a bot request. */
  madeBy?: BotItemMadeBy
  /** The teammates it is for, by Orca account (`botItemPeopleOfChat`); null or absent: the owner's. */
  actsForAccounts?: readonly string[] | null
  title: string
  description?: string
  doneMeans?: string
  status: 'planned' | 'working'
  links: BotItemLinkInput[]
  /** The thread, issue or pull request the adding turn's work started in, kept on its `made` event. */
  startedIn?: string
  /** Immutable Slack binding recorded on `made` only for verified direct human Slack openers. */
  slackOrigin?: BotItemSlackOrigin
  /** Whom the adding turn acted for, when its read was firm; a close keeps it (see `madeActsFor`). */
  actsFor?: readonly BotRequestAsker[]
}

/** A chat's async question (its journal row) that a bot's item ask carries. */
export type BotItemChatQuestion = { sessionId: string; itemId: string }

export function isBotItemChatQuestion(value: unknown): value is BotItemChatQuestion {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessionId' in value &&
    typeof value.sessionId === 'string' &&
    'itemId' in value &&
    typeof value.itemId === 'string'
  )
}

export type BotItemSetInput = {
  expectedVersion?: number
  title?: string
  description?: string
  doneMeans?: string
  status?: BotItemStatus
  note?: string
  /** With Canceled, or Done with `--force`: the reason. */
  reason?: string
  force?: boolean
  checkedLinks?: readonly string[]
  /** With a status move, written as the agent's comment. With `ask`, only the readable copy a
   *  v1.4.265 CLI sends for hosts without asks; the comment's body is the ask's context. */
  comment?: string
  /** With Needs you: the question line (`--ask`), its quick replies (`--option`) and its context. */
  ask?: BotItemAsk
  /** On the comment `comment` or `ask` writes; admitted and claimed on the host first. */
  images?: readonly BotItemCommentImage[]
  /** Set by the host, never a client: the chat whose conversation's turn asked `ask`, so the
   *  owner's answer goes back to that conversation. */
  askedInConversation?: string
  /** Set by the host, never a client: the asking chat's open async question, which the owner's
   *  answer to this ask (or to a later ask replacing it) settles in that chat. */
  chatQuestion?: BotItemChatQuestion
  /** Set by the host, never a client: suppresses opening a Slack origin card for this ask (and
   *  retires any prior open controls) when the asking turn is private, automated, or differently sourced. */
  suppressSlackOriginCard?: true
  /** Set by the host, never a client: whom the chat that closes the item acts for, kept on the
   *  close so the journal says whose work it was. */
  closedFor?: readonly BotRequestAsker[]
}

/** What a write did. */
export type BotItemWriteOutcome = {
  uid: string
  /** The event it wrote; null when nothing changed. */
  eventId: number | null
  created?: boolean
  unchanged?: boolean
  /** Re-posting the ask already open on the item was a no-op. */
  askAlreadyOpen?: boolean
}

const TEXT_LIMITS = {
  title: BOT_ITEM_LIMITS.title,
  description: BOT_ITEM_LIMITS.description,
  doneMeans: BOT_ITEM_LIMITS.doneMeans,
  note: BOT_ITEM_LIMITS.text,
  text: BOT_ITEM_LIMITS.text
} as const

/** Longer text is refused, never cut: details belong in a linked file. */
export function assertBotItemText(
  field: keyof typeof TEXT_LIMITS,
  value: string | undefined
): void {
  const limit = TEXT_LIMITS[field]
  if (value !== undefined && value.length > limit) {
    throw new BotItemError(
      'invalid_argument',
      `${field} is ${value.length} characters; the limit is ${limit}. Put the details in a file and link it.`
    )
  }
}

/** What a Waiting item waits on: one line, refused when missing or longer, in the caller's words (an
 *  agent's name its CLI flags; the owner's don't). */
export function botItemWaitText(
  note: string | undefined,
  words: { missing: string; tooLong: string }
): string {
  const text = note?.trim() ?? ''
  if (!text) {
    throw new BotItemError('invalid_argument', words.missing)
  }
  if (text.length > BOT_ITEM_LIMITS.wait || /[\r\n]/.test(text)) {
    throw new BotItemError('invalid_argument', words.tooLong)
  }
  return text
}

/** A status move's comment data. With an ask, it holds the question lines and their quick replies, and
 *  a host-built `text` spelling them out for readers without the ask; the sent `comment` (a copy for
 *  hosts without asks) is not kept. */
export function botItemCommentData(
  comment: string | undefined,
  ask: BotItemAsk | undefined
): { text: string; ask?: BotItemAsk } {
  if (!ask) {
    return { text: comment ?? '' }
  }
  const parsed = BotItemAskSchema.safeParse(ask)
  if (!parsed.success) {
    throw new BotItemError('invalid_argument', parsed.error.issues[0]?.message ?? 'Invalid --ask.')
  }
  const text = botItemAskText(parsed.data)
  assertBotItemText('text', text)
  return { text, ask: parsed.data }
}

/** True when `data` already holds the same ask and routing metadata as an incoming Needs you set. */
export function botItemEventMatchesOpenAsk(
  data: Record<string, unknown>,
  ask: BotItemAsk,
  changes: Pick<BotItemSetInput, 'images' | 'askedInConversation' | 'chatQuestion'>
): boolean {
  if (Boolean(changes.images?.length) || botItemCommentImages(data).length > 0) {
    return false
  }
  if (changes.askedInConversation && data.askedInConversation !== changes.askedInConversation) {
    return false
  }
  if (changes.chatQuestion) {
    const kept = isBotItemChatQuestion(data.chatQuestion) ? data.chatQuestion : null
    if (
      kept?.sessionId !== changes.chatQuestion.sessionId ||
      kept?.itemId !== changes.chatQuestion.itemId
    ) {
      return false
    }
  }
  const existing = botItemAskOf(data)
  return existing !== null && botItemAsksEqual(existing, ask)
}

/** True when two parsed asks have identical context, question prompts, options, and flags. */
export function botItemAsksEqual(a: BotItemAsk, b: BotItemAsk): boolean {
  if ((a.context ?? '') !== (b.context ?? '') || a.questions.length !== b.questions.length) {
    return false
  }
  return a.questions.every((qa, index) => {
    const qb = b.questions[index]!
    return (
      qa.prompt === qb.prompt &&
      qa.recommended === qb.recommended &&
      Boolean(qa.multi) === Boolean(qb.multi) &&
      qa.options.length === qb.options.length &&
      qa.options.every((oa, at) => {
        const ob = qb.options[at]!
        return oa.label === ob.label && (oa.detail ?? '') === (ob.detail ?? '')
      })
    )
  })
}

/** Each link once, first spelling kept: what an add checks and then stores. */
export function uniqueBotItemLinks(links: readonly BotItemLinkInput[]): BotItemLinkInput[] {
  const seen = new Set<string>()
  return links.filter((link) => {
    const key = linkWords(link)
    return seen.has(key) ? false : (seen.add(key), true)
  })
}

/** Everything an add checks before it writes, so a request for another chat is refused before it is sent. */
export function assertBotItemAddable(input: {
  title: string
  description?: string
  doneMeans?: string
  links: readonly BotItemLinkInput[]
}): void {
  assertBotItemText('title', input.title)
  assertBotItemText('description', input.description)
  assertBotItemText('doneMeans', input.doneMeans)
  if (!input.title.trim()) {
    throw new BotItemError('invalid_argument', 'An item needs a title.')
  }
  assertBotItemLinkRoom(0, input.links.length)
}

/** The one link bound, on every path that adds links: `held` on the item now, `adding` new ones. */
export function assertBotItemLinkRoom(held: number, adding = 1): void {
  if (held + adding > BOT_ITEM_LIMITS.links) {
    throw new BotItemError(
      'invalid_argument',
      `An item takes up to ${BOT_ITEM_LIMITS.links} links.`
    )
  }
}

/** The items file, next to bot-work.sqlite in the profile folder. */
export function botItemsStoreFile(userDataPath: string): string {
  return join(userDataPath, 'bot-items.sqlite')
}

/** True when the items file exists, false only on ENOENT; rethrows EACCES/IO errors so callers fail closed. */
export async function botItemsFileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/** Any change the item's own chat didn't make mails that chat. */
export function mailsItemChat(item: BotItemRecord, actor: BotItemActor): boolean {
  return actor.kind === 'owner' || (actor.kind === 'bot' && actor.chatId !== item.chatId)
}

export function linkWords(link: BotItemLinkInput): string {
  return `${link.kind}:${link.ref}`
}
