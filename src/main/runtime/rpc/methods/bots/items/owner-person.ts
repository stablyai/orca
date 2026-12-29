// Who acts from an Items panel, the owner or a teammate on a shared agent with the same powers, and
// their own seen mark: one place for every bots.items.owner.* method.
import { botItemEventId, parseBotItemEventId } from '../../../../../../shared/bots/items/bot-items'
import type { BotChatPerson } from '../../../../../../shared/bots/chat-tree/bot-chat-tree'
import {
  BOT_TEAMMATE_FALLBACK_NAME,
  botShareGivenName
} from '../../../../../../shared/bots/chats/bot-home-of'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  sameBotItemActivityMarks,
  type BotItemActivityMark
} from '../../../../../../shared/bots/items/bot-item-activity-marks'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { BOT_ITEM_OWNER_VIEWER } from '../../../../../bots/items/bot-item-author'
import type { BotItemOwnerActor } from '../../../../../bots/items/bot-items-input'
import { actingTeammateOf } from '../../../../../bots/team-share/bot-share-chats'
import { isOwnersView } from '../../../../../bots/team-share/teammate-view-caller'
import type { RpcContext } from '../../../core'
import { ownerOnly } from '../access/caller-gates'

const REFUSAL = 'Only your owner changes items this way, in Orca.'

function pairedPersonOf(context: RpcContext): BotChatPerson | null {
  const { caller } = context
  if (caller?.kind !== 'paired-device' || isOwnersView(context.callerScope)) {
    return null
  }
  const connectionClaim =
    context.clientKind === 'mobile' ? undefined : (context.deviceSelf?.orcaAccount() ?? null)
  const claim = context.runtime.parts.host.pairedDeviceAccount(caller.deviceId, connectionClaim)
  if (!claim?.id) {
    return null
  }
  const hostAccountId = context.runtime.parts.bots.getConnectorCloud()?.signedInAccount() ?? null
  if (hostAccountId && claim.id === hostAccountId) {
    return null
  }
  return { accountId: claim.id, name: claim.name?.trim() || BOT_TEAMMATE_FALLBACK_NAME }
}

/** The panel's person: the owner, or the teammate / paired account acting on the item. */
export function ownerActor(context: RpcContext): BotItemOwnerActor {
  ownerOnly(context, REFUSAL)
  context.runtime.parts.bots.records.assertEnabled()
  const share = actingTeammateOf(context)
  const person = share
    ? {
        accountId: share.accountId,
        name: botShareGivenName(
          context.runtime.parts.bots.records.list().find((bot) => bot.id === share.botId) ?? {},
          share.accountId
        )
      }
    : pairedPersonOf(context)
  return {
    kind: 'owner',
    ...(context.pairedDeviceId ? { device: context.pairedDeviceId } : {}),
    ...(person ? { person } : {})
  }
}

/** The caller as an unseen mark's viewer: the owner, or the teammate / paired account. */
export function itemsViewerOf(context: RpcContext): string {
  return (
    actingTeammateOf(context)?.accountId ??
    pairedPersonOf(context)?.accountId ??
    BOT_ITEM_OWNER_VIEWER
  )
}

/** Items a call names must be its named bot's (the shared bot, on a teammate's call). */
export function assertItemsOfBot(
  botId: string | undefined,
  items: readonly { ownerBotId: string; number: number }[]
): void {
  const stray = botId === undefined ? undefined : items.find((item) => item.ownerBotId !== botId)
  if (stray) {
    throw new BotItemError('not_found', `No item ${stray.number}.`)
  }
}

/** The caller's own seen mark on the bot: the owner's, or the teammate / paired account's. */
export function itemsSeenOf(context: RpcContext, bot: Bot | undefined): number {
  return itemsSeenForViewer(itemsViewerOf(context), bot) ?? 0
}

/** The viewer's own seen mark on the bot; undefined before they saw anything. */
export function itemsSeenForViewer(viewer: string, bot: Bot | undefined): number | undefined {
  return viewer === BOT_ITEM_OWNER_VIEWER ? bot?.itemsSeen : bot?.itemsSeenBy?.[viewer]
}

/** Moves the caller's own seen mark up to `latest`; the mark as saved. */
export async function markItemsSeen(
  context: RpcContext,
  botId: string,
  latest: number,
  commentItem?: string
): Promise<string> {
  const bots = context.runtime.parts.bots.records
  const viewer = itemsViewerOf(context)
  const current = bots.list().find((bot) => bot.id === botId)
  const saved = itemsSeenForViewer(viewer, current) ?? 0
  const readsOf = (bot: Bot | undefined) =>
    viewer ? bot?.itemCommentReadsBy?.[viewer] : bot?.itemCommentReads
  const known = readsOf(current)
  if (latest <= (commentItem ? (known?.seen[commentItem] ?? known?.baseline ?? saved) : saved)) {
    return botItemEventId(saved)
  }
  const updated = await bots.update(botId, (bot) => {
    const cursor = itemsSeenForViewer(viewer, bot) ?? 0
    const reads = readsOf(bot) ?? { baseline: cursor, seen: {} }
    const next =
      commentItem && latest > (reads.seen[commentItem] ?? reads.baseline)
        ? { ...reads, seen: { ...reads.seen, [commentItem]: latest } }
        : reads
    const seen = commentItem ? cursor : Math.max(cursor, latest)
    return viewer
      ? {
          itemsSeenBy: { ...bot.itemsSeenBy, [viewer]: seen },
          itemCommentReadsBy: { ...bot.itemCommentReadsBy, [viewer]: next }
        }
      : { itemsSeen: seen, itemCommentReads: next }
  })
  return botItemEventId(itemsSeenOf(context, updated))
}

/** The caller's own Activity marks on the bot's items: the owner's, or the teammate's. */
export function itemMarksOf(context: RpcContext, bot: Bot): Record<string, BotItemActivityMark> {
  const share = actingTeammateOf(context)
  return (share ? bot.itemActivityMarksBy?.[share.accountId] : bot.itemActivityMarks) ?? {}
}

/** The caller's own clear of every item of the bot, through an event id; 0 when none. */
export function itemsClearedOf(context: RpcContext, bot: Bot): number {
  const share = actingTeammateOf(context)
  return (share ? bot.itemsClearedBy?.[share.accountId] : bot.itemsCleared) ?? 0
}

/** The event a mark call clears every item through, never past the bot's newest: a later item is news nobody
 *  cleared. 0 when the call names none. */
export async function itemsClearToOf(
  context: RpcContext,
  botId: string,
  clearedThrough: string | undefined
): Promise<number> {
  const at = clearedThrough === undefined ? 0 : parseBotItemEventId(clearedThrough)
  if (at === null) {
    throw new BotItemError('invalid_argument', 'clearedThrough takes an event id such as e41.')
  }
  return at > 0
    ? Math.min(at, await context.runtime.parts.bots.botItems.store().latestEventId(botId))
    : 0
}

/**
 * The bot change that saves `marks` and a clear through `clearTo` as the caller's own, leaving everyone else's as
 * they are; null when neither moves, so there is no bot write and no notice making every client re-read the list.
 */
export function itemMarksChange(
  context: RpcContext,
  bot: Bot,
  marks: Record<string, BotItemActivityMark>,
  clearTo: number
): Partial<Bot> | null {
  const cleared = itemsClearedOf(context, bot)
  if (sameBotItemActivityMarks(itemMarksOf(context, bot), marks) && clearTo <= cleared) {
    return null
  }
  const share = actingTeammateOf(context)
  const through = Math.max(cleared, clearTo)
  if (share) {
    return {
      itemActivityMarksBy: { ...bot.itemActivityMarksBy, [share.accountId]: marks },
      ...(through > 0
        ? { itemsClearedBy: { ...bot.itemsClearedBy, [share.accountId]: through } }
        : {})
    }
  }
  return { itemActivityMarks: marks, ...(through > 0 ? { itemsCleared: through } : {}) }
}
