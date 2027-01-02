// `worker-start --item`: the start names the item as its origin, honored from any agent's own chat on this
// computer (never a worker or background run), on an open item; the worker is the caller's own. The Dispatch then keeps
// `bot-item:<uid>`, and the items host links it from orchestration's own record.
import { isOpenBotItemStatus, type BotItem } from '#shared/bots/items/bot-items'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { assertBotItemLinkRoom } from '../../../../../bots/items/bot-items-input'
import { lineageAncestors } from '../../../../../bots/items/bot-item-dispatch-facts'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../../core'
import { botItemHandoffMailId } from '#shared/bots/items/bot-item-note-runs'
import { itemsWriter } from './items-caller'
import { resolveItem } from './write-support'

export const BOT_ITEM_ORIGIN_PREFIX = 'bot-item:'

/** What worker-start's receipt names, so a wrong `--item` number is seen at once. */
export type LinkedBotItem = {
  number: number
  title: string
  chatTitle: string | null
  /** Set only when the item isn't the caller's own. */
  otherBotOwner?: BotItem['owner']
  /** Set only when the caller's own item stays Needs you because a question is still open. */
  openQuestion?: string
}

/** The checked origin to record, `bot-item:<uid>`, and the item it links; refused for anything else. */
export async function checkedWorkerOrigin(
  origin: string,
  context: Pick<RpcContext, 'runtime' | 'orchestrationCaller'>,
  /** A follow-up's Dispatch: a chain the item links already adds no link. */
  followUpOf?: string
): Promise<{
  origin: string
  itemUid: string
  linkedItem: LinkedBotItem
  /** The mail that handed the item over (`bot item add --for`), and the chat holding the item now. */
  itemHandoff?: { messageId: string; chatId: string }
  itemWaitEvent?: number
}> {
  if (!origin.startsWith(BOT_ITEM_ORIGIN_PREFIX)) {
    throw new BotItemError('invalid_argument', 'A worker origin is set by `worker-start --item`.')
  }
  context.runtime.parts.bots.records.assertEnabled()
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? undefined
  // The caller's session comes from its credentials, not its say-so.
  const writer = itemsWriter(sessionId, { runtime: context.runtime, pairedDeviceId: undefined })
  const store = context.runtime.parts.bots.botItems.store()
  const item = await resolveItem(store, origin.slice(BOT_ITEM_ORIGIN_PREFIX.length), writer.bot.id)
  if (!isOpenBotItemStatus(item.status)) {
    const closed = item.status === 'done' ? 'done' : 'canceled'
    throw new BotItemError(
      'item_closed',
      item.ownerBotId === writer.bot.id
        ? `Item ${item.number} is ${closed}; reopen it with \`orca bot item set ${item.number} --status in-progress\`, or add a new one.`
        : `Item ${item.number} is ${closed}. Ask its bot.`
    )
  }
  // Refused before the worker starts: a full item would leave it running unlinked.
  const links = await store.links(item.uid)
  const continues = followUpOf
    ? lineageAncestors(context.runtime.parts.orchestration.getOrchestrationDb(), followUpOf)
    : []
  const linked = links.some((link) => link.kind === 'dispatch' && continues.includes(link.ref))
  if (!linked) {
    assertBotItemLinkRoom(links.length)
  }
  const ownItem = item.ownerBotId === writer.bot.id
  const openQuestion =
    ownItem &&
    item.status === 'needs_you' &&
    Boolean((await store.viewRows([item.uid], true)).waitingAsks[item.uid])
      ? `Item ${item.number} stays Needs you while a question is open; if this work supersedes it, run \`orca bot item set ${item.number} --status in-progress\`.`
      : undefined
  return {
    origin: `${BOT_ITEM_ORIGIN_PREFIX}${item.uid}`,
    itemUid: item.uid,
    ...(item.madeBy
      ? { itemHandoff: { messageId: botItemHandoffMailId(item.uid), chatId: item.chatId } }
      : {}),
    // An implicit follow-up inherits the same origin, but only an explicit one takes up this wait.
    itemWaitEvent:
      linked && item.status === 'waiting' && ownItem ? (item.waitEvent ?? undefined) : undefined,
    linkedItem: {
      number: item.number,
      title: item.title,
      chatTitle: context.runtime.parts.bots.botItems.owningChat(item).title,
      ...(ownItem
        ? {}
        : {
            otherBotOwner: {
              botId: item.ownerBotId,
              name:
                context.runtime.parts.bots.records.list().find((bot) => bot.id === item.ownerBotId)
                  ?.name ?? null
            }
          }),
      ...(openQuestion ? { openQuestion } : {})
    }
  }
}

/** Stamps the checked origin onto worker-start params and defaults a new task's title to the item's title. */
export function withCheckedWorkerOrigin<
  T extends { task?: string; retryOf?: string; taskTitle?: string; origin?: string }
>(params: T, checked: { origin: string; linkedItem: LinkedBotItem } | undefined): T {
  if (!checked) {
    return params
  }
  const itemTaskTitle =
    !params.task && !params.retryOf && !params.taskTitle?.trim()
      ? checked.linkedItem.title.trim() || undefined
      : undefined
  return {
    ...params,
    origin: checked.origin,
    ...(itemTaskTitle ? { taskTitle: itemTaskTitle } : {})
  }
}
