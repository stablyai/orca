// What every `bots.items.*` write shares: the item a number names, its links as typed refs, and the
// item it answers with.
import { botOfCaller } from '../../../../../bots/access/bot-of-caller'
import { join } from 'node:path'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { botOfAddress, parseBotAddress } from '../../../../../../shared/bot-roster'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  botItemEventId,
  botItemPrRefOfUrl,
  parseBotItemNumber,
  parseBotItemPrRef,
  type BotItem
} from '../../../../../../shared/bots/items/bot-items'
import {
  terminalItemLinkRefusal,
  terminalWorkerTargetOfRef
} from '../../../../../../shared/bots/items/bot-item-terminal-ref'
import { botNotFound } from '../../../../../bots/requests/bot-request-policy'
import { botHomeSpellings } from '../../../../../bots/workspaces/bot-home'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import type {
  BotItemLinkInput,
  BotItemWriteOutcome
} from '../../../../../bots/items/bot-items-input'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import { noteBotItemWrite } from '../../../../../bots/items/bot-item-chat-notes'
import {
  askingMove,
  notifyBotItemQuestion
} from '../../../../../bots/items/bot-item-question-notice'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { runtimeBotOwnerNotice } from '../../../../../bots/automations/bot-could-not-finish'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../../core'
import { itemsWriter, type BotItemWriter } from './items-caller'
import { botItemsForClient } from './waiting-compat'

export type BotItemWriteResult = {
  item: BotItem
  eventId: string | null
  created?: boolean
  unchanged?: boolean
  /** Set only when the item isn't the writer's own. */
  otherBotOwner?: BotItem['owner']
  /** A Needs you ask that may be hard to read, or one still open: why, and one tip for the bot. */
  advice?: BotItemWriteOutcome['advice']
  /** Whether Orca posts the question in the Slack thread, or the assistant asks it there. */
  slackQuestion?: string
  /** Another bot's item whose chat is stopped at a usage limit: until when it waits. */
  waits?: string
  /** A sentence for the owner, once per person. */
  intro?: string
}

/** Stops a write when the caller is not a bot chat, before any store work. The writer is the session
 *  the host verified; a different `callerSessionId` is refused. */
export function writerOf(params: { callerSessionId?: string }, context: RpcContext): BotItemWriter {
  context.runtime.parts.bots.records.assertEnabled()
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

/** By how that bot asks its owner; the default's for a caller that is none. */
export const lostItemOf = ({ runtime }: Pick<RpcContext, 'runtime'>, bot: Bot | null): string =>
  botWorkChoiceTexts(runtime.parts.bots.records.workChoices(bot)).questions.lostItem

/** `resolveItem` for a bot's own command. */
export const itemOfBot = (context: RpcContext, bot: Bot | null, ref: string) =>
  resolveItem(context.runtime.parts.bots.botItems.store(), ref, bot?.id, () =>
    lostItemOf(context, bot)
  )

/** The bot whose own run a command came from, as the host verified it. */
export const callerBotId = (context: Pick<RpcContext, 'runtime' | 'orchestrationCaller'>) =>
  botOfCaller(
    context.runtime,
    sessionCallerOf(context.orchestrationCaller)?.sessionId ?? undefined,
    undefined
  )?.id

const ITEM_UID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

/** The item a number or uid names on this host, or null; `saidBy`: the bot that names it. */
export async function findItem(
  store: BotItemsRemote,
  ref: string,
  saidBy?: string
): Promise<BotItemRecord | null> {
  const number = parseBotItemNumber(ref)
  return number === null ? store.get(ref.trim()) : store.byNumber(number, saidBy)
}

/** `findItem`, refusing a ref that names none. */
export async function resolveItem(
  store: BotItemsRemote,
  ref: string,
  saidBy?: string,
  /** What an asking bot does about one nothing made (`lostItemOf`). */
  lostItem = () => botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS).questions.lostItem
): Promise<BotItemRecord> {
  const item = await findItem(store, ref, saidBy)
  if (!item) {
    const trimmed = ref.trim()
    // Only a uid, which a request names before its item is there, can be one that was never made.
    throw new BotItemError(
      'not_found',
      !ITEM_UID.test(trimmed)
        ? `No item ${parseBotItemNumber(ref) ?? trimmed} on this computer. \`orca bot item list --all\` lists them.`
        : `Item ${trimmed} was never made: a request named it, but making it failed. ${lostItem()}`
    )
  }
  return item
}

function readActiveTurnIdentity(
  work:
    | Awaited<
        ReturnType<NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>['currentWork']>
      >
    | undefined
): { turnId: string; startedAt?: number } | null {
  const active = work?.activeTurn()
  if (!active) {
    return null
  }
  const turn = readAgentJournalTurn(active.item.body)
  return { turnId: active.turnId, startedAt: turn?.startedAt ?? turn?.requestedAt }
}

/** What a write answers with: the item as it is now, and what the write did. The writer's chat shows
 *  the write as an item note; a write that asks the owner tells them. */
export async function writeResult(
  context: Pick<RpcContext, 'runtime' | 'clientKind' | 'clientCapabilities'>,
  outcome: BotItemWriteOutcome,
  writer: BotItemWriter,
  linkCommand = false
): Promise<BotItemWriteResult> {
  const { runtime } = context
  const store = runtime.parts.bots.botItems.store()
  const record = await store.get(outcome.uid)
  if (!record) {
    throw new BotItemError('not_found', 'The item is gone.')
  }
  // Capture the originating turn before async item work so a slow write never marks a later turn.
  const originatingTurn =
    outcome.asked === true &&
    outcome.eventId !== null &&
    record.ownerBotId === writer.bot.id &&
    writer.actsForAccounts == null
      ? readActiveTurnIdentity(
          await getStructuredAgentSessionHost()
            ?.currentWork(writer.sessionId)
            .catch(() => null)
        )
      : null
  runtime.parts.bots.botItems.numbers.saw(record.number)
  runtime.parts.bots.botItems.changed([record])
  if (outcome.asked) {
    runtime.parts.bots.botChangeNotices.hurry()
  }
  const [view] = await runtime.parts.bots.botItems.views([record])
  const [item] = botItemsForClient([view!], context)
  if (outcome.eventId !== null) {
    const write = await noteBotItemWrite(
      store,
      writer.sessionId,
      record,
      outcome.eventId,
      item!.links,
      linkCommand
    )
    // An answer or a newer ask can land before the notice goes out, and nothing would withdraw it then.
    const later = askingMove(write) ? await store.events(record.uid, outcome.eventId, 16) : []
    if (!later.some((event) => event.kind === 'status')) {
      const owner = runtime.parts.bots.records.list().find((bot) => bot.id === record.ownerBotId)
      const askNotificationId = notifyBotItemQuestion(
        runtimeBotOwnerNotice(runtime),
        owner,
        item!,
        write,
        record.actsForAccounts
      )
      if (askNotificationId && originatingTurn) {
        runtime.parts.bots.botItems.noteAskedOwnerInTurn(
          writer.sessionId,
          originatingTurn.turnId,
          askNotificationId,
          originatingTurn.startedAt
        )
      }
    }
  }
  // A write from another chat of the bot owes the item's chat a mail.
  await runtime.parts.bots.botItems.sendOwedMail()
  const { uid: _uid, eventId, asked: _asked, ...rest } = outcome
  return {
    item: item!,
    eventId: eventId === null ? null : botItemEventId(eventId),
    ...(record.ownerBotId === writer.bot.id ? {} : { otherBotOwner: item!.owner }),
    ...rest
  }
}

/** A bot named the way mail names it, or `me`: the caller's own bot. */
export function botNamed(value: string, writer: Bot, bots: readonly Bot[]): Bot {
  const name = parseBotAddress(value) ?? value
  const bot = name.toLowerCase() === 'me' ? writer : botOfAddress(bots, name)
  if (!bot) {
    throw new BotItemError('invalid_argument', botNotFound(name, bots).message)
  }
  return bot
}

/** `dispatch:<id>`, `automation:<id>`, `item:<n>`, `pr:<owner/repo#n>`, a URL (a GitHub PR URL is that PR), or a
 *  path. One form per thing, so `item list --link` finds it however it was written. */
export function parseItemLink(ref: string): BotItemLinkInput {
  const value = ref.trim()
  const [scheme = '', ...rest] = value.split(':')
  const body = rest.join(':')
  if ((scheme === 'dispatch' || scheme === 'automation') && body) {
    return { kind: scheme, ref: body }
  }
  if (scheme === 'item') {
    const number = parseBotItemNumber(value)
    if (number === null) {
      throw new BotItemError('invalid_argument', `${value}: an item link is item:<number>.`)
    }
    return { kind: 'item', ref: String(number) }
  }
  if (scheme === 'pr') {
    if (!parseBotItemPrRef(body)) {
      throw new BotItemError('invalid_argument', `${value}: a PR link is pr:<owner/repo#number>.`)
    }
    return { kind: 'pr', ref: body.trim() }
  }
  if (/^https?:\/\//i.test(value)) {
    const pr = botItemPrRefOfUrl(value)
    if (!pr) {
      return { kind: 'url', ref: value }
    }
    return {
      kind: 'pr',
      ref: pr,
      ...(/^https?:\/\/www\./i.test(value) ? { legacyUrl: value } : {})
    }
  }
  if (!value) {
    throw new BotItemError('invalid_argument', 'An empty link.')
  }
  return { kind: 'file', ref: scheme === 'file' && body ? body : value }
}

/** Refuses a link to an item this computer doesn't have. */
export async function assertLinkedItemsExist(
  store: BotItemsRemote,
  links: readonly BotItemLinkInput[]
): Promise<void> {
  const numbers = links.flatMap((link) => (link.kind === 'item' ? [link.ref] : []))
  await Promise.all(numbers.map((number) => resolveItem(store, number)))
}

/** A file in the folder of the item's bot, by its path there: one form, from whichever folder it was linked. */
export async function itemLinkInBotFolder(
  link: BotItemLinkInput,
  bot: Pick<Bot, 'folder'> | undefined
): Promise<BotItemLinkInput> {
  if (link.kind !== 'file' || !bot?.folder) {
    return link
  }
  const homes = await botHomeSpellings(bot)
  const path = homes.map((root) => relativePathInsideRoot(root, link.ref)).find(Boolean)
  return path
    ? { ...link, ref: path, legacyPaths: [link.ref, ...homes.map((root) => join(root, path))] }
    : link
}

/** What `item list --link` looks for. `fullPath` is the typed file as its caller's folder has it, so
 *  the item matches however its link was stored. */
export async function searchedItemLink(
  ref: string,
  fullPath: string | undefined,
  bot: Pick<Bot, 'folder'> | undefined
): Promise<BotItemLinkInput> {
  const typed = parseItemLink(ref)
  if (typed.kind !== 'file' || !fullPath) {
    return itemLinkInBotFolder(typed, bot)
  }
  const link = await itemLinkInBotFolder({ kind: 'file', ref: fullPath }, bot)
  return { ...link, legacyPaths: [...(link.legacyPaths ?? []), typed.ref] }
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
