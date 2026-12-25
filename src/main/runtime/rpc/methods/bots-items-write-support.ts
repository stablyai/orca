// What every `bots.items.*` write shares: the item a number names, its links as typed refs, and the
// item it answers with.
import { botOfAddress, parseBotAddress } from '../../../../shared/bot-roster'
import type { Bot } from '../../../../shared/bot-types'
import {
  botItemEventId,
  botItemPrRefOfUrl,
  parseBotItemPrRef,
  type BotItem
} from '../../../../shared/bots/bot-items'
import {
  terminalItemLinkRefusal,
  terminalWorkerTargetOfRef
} from '../../../../shared/bots/bot-item-terminal-ref'
import type { BotItemNamedLink } from '../../../../shared/bots/bot-item-linked-item'
import type { BotItemAskAdvice } from '../../../../shared/bots/bot-item-ask-advice'
import { botOfCaller } from '../../../bots/access/bot-of-caller'
import { botNotFound } from '../../../bots/requests/bot-request-policy'
import { BotItemError } from '../../../bots/bot-item-error'
import type { BotItemLinkInput, BotItemWriteOutcome } from '../../../bots/bot-items-input'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { noteBotItemWrite } from '../../../bots/bot-item-chat-notes'
import { askingMove, notifyBotItemQuestion } from '../../../bots/bot-item-question-notice'
import { runtimeBotOwnerNotice } from '../../../bots/automations/bot-could-not-finish'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../core'
import { itemsWriter, type BotItemWriter } from './bots-items-caller'
import { itemsForReader } from './bots-items-teammate-view'
import { botItemsForClient } from './bots-items-waiting-compat'

export type BotItemWriteResult = {
  item: BotItem
  eventId: string | null
  created?: boolean
  unchanged?: boolean
  /** A Needs you ask that may be hard to read: why, and one tip for the bot. */
  advice?: BotItemAskAdvice
  /** The items this write's `item:` refs named, so a mistyped number shows whose item it reached. */
  linkedItems?: BotItemNamedLink[]
}

/** Stops a write when the caller is not a bot chat, before any store work. The writer is the session
 *  the host verified; a different `callerSessionId` is refused. */
export function writerOf(params: { callerSessionId?: string }, context: RpcContext): BotItemWriter {
  context.runtime.bots.assertEnabled()
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? undefined
  if (
    !sessionId ||
    (params.callerSessionId !== undefined && params.callerSessionId !== sessionId)
  ) {
    throw new BotItemError(
      'invalid_argument',
      "Only a bot writes items, from one of its own chats. Run this from the bot's chat."
    )
  }
  return itemsWriter(sessionId, context)
}

/** The item a number (as the CLI shows it) or uid names on this host; null when none does. */
async function findItem(store: BotItemsRemote, ref: string): Promise<BotItemRecord | null> {
  return /^\d+$/.test(ref) ? store.byNumber(Number(ref)) : store.get(ref)
}

export async function resolveItem(store: BotItemsRemote, ref: string): Promise<BotItemRecord> {
  const trimmed = ref.trim()
  const item = await findItem(store, trimmed)
  if (!item) {
    throw new BotItemError(
      'not_found',
      /^\d+$/.test(trimmed)
        ? `No item ${trimmed} on this computer. \`orca bot item list --all\` lists them.`
        : `Item ${trimmed} was never made: a request named it, but making it failed. If it is still wanted, add it with \`orca bot item add\`.`
    )
  }
  return item
}

type ItemReader = Pick<RpcContext, 'runtime' | 'clientKind' | 'clientCapabilities' | 'callerScope'>

/** One item as this caller reads it. */
export async function itemView(context: ItemReader, record: BotItemRecord): Promise<BotItem> {
  const views = await context.runtime.botItems.views([record])
  const [item] = botItemsForClient(itemsForReader(views, context), context)
  return item!
}

/** What a write answers with: the item as it is now, and what the write did. The writer's chat shows
 *  the write as an item note; a write that asks the owner tells them. */
export async function writeResult(
  context: ItemReader,
  outcome: BotItemWriteOutcome,
  writer: BotItemWriter,
  named: readonly BotItemLinkInput[] = []
): Promise<BotItemWriteResult> {
  const { runtime } = context
  const store = runtime.botItems.store()
  const record = await store.get(outcome.uid)
  if (!record) {
    throw new BotItemError('not_found', 'The item is gone.')
  }
  runtime.botItems.numbers.saw(record.number)
  runtime.botItems.changed([record])
  const item = await itemView(context, record)
  if (outcome.eventId !== null) {
    const write = await noteBotItemWrite(
      store,
      writer.sessionId,
      record,
      outcome.eventId,
      item.links
    )
    // An answer or a newer ask can land before the notice goes out, and nothing would withdraw it then.
    const later = askingMove(write) ? await store.events(record.uid, outcome.eventId, 16) : []
    if (!later.some((event) => event.kind === 'status')) {
      const owner = runtime.bots.list().find((bot) => bot.id === record.ownerBotId)
      notifyBotItemQuestion(
        runtimeBotOwnerNotice(runtime),
        owner,
        item,
        write,
        record.actsForAccounts
      )
    }
  }
  // A write from another chat of the bot owes the item's chat a mail.
  await runtime.botItems.sendOwedMail()
  const { uid: _uid, eventId, ...rest } = outcome
  const linkedItems = namedItemLinks(item, named, writer.bot.id)
  return {
    item,
    eventId: eventId === null ? null : botItemEventId(eventId),
    ...rest,
    ...(linkedItems.length > 0 ? { linkedItems } : {})
  }
}

/** The item links among `named` as `item` now shows them, marked when not the writing bot's own. */
export function namedItemLinks(
  item: BotItem,
  named: readonly BotItemLinkInput[],
  writerBotId: string
): BotItemNamedLink[] {
  const refs = new Set(named.flatMap((link) => (link.kind === 'item' ? [link.ref] : [])))
  return item.links.flatMap((link) => {
    if (link.kind !== 'item' || !link.item || !refs.has(link.ref)) {
      return []
    }
    const { number, owner, title } = link.item
    return [{ ref: link.ref, number, owner, title, anotherBot: owner.botId !== writerBotId }]
  })
}

/** A bot named the way mail names it, or `me`: the caller's own bot. */
export function botNamed(value: string, writer: Bot, bots: readonly Bot[]): Bot {
  const bot = botOfName(value, writer, bots)
  if (!bot) {
    const name = parseBotAddress(value) ?? value
    throw new BotItemError('invalid_argument', botNotFound(name, bots).message)
  }
  return bot
}

/** `botNamed`, or null when no bot has that name (`me` with no calling bot included). */
export function botOfName(value: string, caller: Bot | null, bots: readonly Bot[]): Bot | null {
  const name = parseBotAddress(value) ?? value
  return name.toLowerCase() === 'me' ? caller : botOfAddress(bots, name)
}

/** `dispatch:<id>`, `automation:<id>`, `item:<uid, number or bot#number>`, `pr:<owner/repo#n>`,
 *  a URL (a GitHub PR URL is that PR), or a path. One form per thing, so `item list --link` finds it
 *  however it was written; an `item:` link is stored by uid once `itemLinksByUid` resolves it. */
export function parseItemLink(ref: string): BotItemLinkInput {
  const value = ref.trim()
  const [scheme = '', ...rest] = value.split(':')
  const body = rest.join(':')
  if ((scheme === 'dispatch' || scheme === 'automation') && body) {
    return { kind: scheme, ref: body }
  }
  if (scheme === 'item') {
    if (!body.trim()) {
      throw new BotItemError(
        'invalid_argument',
        `${value}: an item link is item:<number>, item:<bot>#<number> or item:<uid>.`
      )
    }
    return { kind: 'item', ref: body.trim() }
  }
  if (scheme === 'pr') {
    if (!parseBotItemPrRef(body)) {
      throw new BotItemError('invalid_argument', `${value}: a PR link is pr:<owner/repo#number>.`)
    }
    return { kind: 'pr', ref: body.trim() }
  }
  if (/^https?:\/\//i.test(value)) {
    const pr = botItemPrRefOfUrl(value)
    return pr ? { kind: 'pr', ref: pr } : { kind: 'url', ref: value }
  }
  if (!value) {
    throw new BotItemError('invalid_argument', 'An empty link.')
  }
  return { kind: 'file', ref: scheme === 'file' && body ? body : value }
}

/** Like `parseItemLink`, but refuses terminal handles and agent session IDs. Explicit `file:` refs
 *  (which the CLI sends when a matching bare file exists in the caller's folder) are kept. */
export function parseWritableItemLink(ref: string, item: number | string): BotItemLinkInput {
  const parsed = parseItemLink(ref)
  const value = ref.trim()
  const [scheme = '', ...rest] = value.split(':')
  const explicitFile = scheme === 'file' && rest.join(':').length > 0
  if (parsed.kind === 'file' && !explicitFile) {
    const terminal = terminalWorkerTargetOfRef(value)
    if (terminal !== null) {
      throw new BotItemError('invalid_argument', terminalItemLinkRefusal(terminal, item))
    }
  }
  return parsed
}

/** Each `item:` link by the uid of the item it names on this host; refused when it names no item,
 *  another bot's than the one it says, or `self`, the item being linked. */
export async function itemLinksByUid(
  store: BotItemsRemote,
  links: readonly BotItemLinkInput[],
  botOf: (name: string) => Bot | null,
  self?: string
): Promise<BotItemLinkInput[]> {
  return Promise.all(
    links.map(async (link) => {
      if (link.kind !== 'item') {
        return link
      }
      const target = await linkedItemOf(store, link.ref, botOf)
      if (!target) {
        throw new BotItemError(
          'not_found',
          `item:${link.ref}: no such item on this computer. \`orca bot item list --bot <name> --all\` lists a bot's items.`
        )
      }
      if (target.uid === self) {
        throw new BotItemError('invalid_argument', `Item ${target.number} can't link itself.`)
      }
      return { kind: 'item', ref: target.uid }
    })
  )
}

/** The link `item list --link` finds; an `item:` naming no item matches nothing, as any other would,
 *  and one naming the wrong bot is refused, as in a write. */
export async function listedItemLink(
  params: { link?: string; callerSessionId?: string },
  context: RpcContext
): Promise<BotItemLinkInput> {
  const { runtime, pairedDeviceId } = context
  const link = parseItemLink(params.link ?? '')
  const botOf = (name: string) =>
    botOfName(
      name,
      botOfCaller(runtime, params.callerSessionId, pairedDeviceId),
      runtime.bots.list()
    )
  const target =
    link.kind === 'item' ? await linkedItemOf(runtime.botItems.store(), link.ref, botOf) : null
  return target ? { kind: 'item', ref: target.uid } : link
}

/** The item an `item:` link's number, `<bot>#<number>` or uid names on this host. */
async function linkedItemOf(
  store: BotItemsRemote,
  ref: string,
  botOf: (name: string) => Bot | null
): Promise<BotItemRecord | null> {
  // The last `#`: a bot's name can hold one. `#4` alone is how an item whose bot is gone shows.
  const [, name = '', number] = /^(.*)#(\d+)$/s.exec(ref) ?? []
  if (number === undefined) {
    return findItem(store, ref)
  }
  const botName = name.trim()
  const bot = botName ? botOf(botName) : null
  if (botName && !bot) {
    throw new BotItemError(
      'invalid_argument',
      `item:${ref}: no bot named ${botName} on this computer. \`orca bot list\` lists them.`
    )
  }
  const target = await findItem(store, number)
  if (bot && target && target.ownerBotId !== bot.id) {
    throw new BotItemError(
      'invalid_argument',
      `item:${ref}: item ${number} is another bot's, not ${bot.name}'s. \`orca bot item show ${number}\` shows whose it is.`
    )
  }
  return target
}

/** A list cursor as a list printed it. */
export function parseCursor(
  cursor: string | undefined
): { at: number; number: number } | undefined {
  const match = cursor ? /^(\d+):(\d+)$/.exec(cursor) : null
  if (cursor && !match) {
    throw new BotItemError('invalid_argument', 'That --cursor is not one this list printed.')
  }
  return match ? { at: Number(match[1]), number: Number(match[2]) } : undefined
}

export function pageSize(limit: number | undefined, fallback: number, max: number): number {
  return Math.min(Math.max(1, Math.floor(limit ?? fallback)), max)
}
