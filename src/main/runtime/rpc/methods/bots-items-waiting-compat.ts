// Remove when every supported release reads Waiting (BOTS_ITEM_WAITING_CAPABILITY).
// A client from before Waiting drops an item whose status it can't parse, so it is shown that item,
// its counts and its moves as In progress, the status it had before Waiting existed.
import {
  BOTS_ITEM_REASSIGN_CAPABILITY,
  ITEM_WAIT_ENDED_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import type { BotItem, BotItemEvent, BotItemStatus } from '../../../../shared/bots/bot-items'
import { actingTeammateOf } from '../../../bots/team-share/bot-share-chats'
import type { RpcContext } from '../core'

type WaitingReader = Pick<
  RpcContext,
  'clientKind' | 'clientCapabilities' | 'caller' | 'callerScope'
>

function readsWaiting(ctx: WaitingReader): boolean {
  // An in-process or local-socket caller is this build; only a negotiated client can predate it.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(BOTS_ITEM_WAITING_CAPABILITY) === true
  )
}

const shown = (status: unknown): unknown => (status === 'waiting' ? 'working' : status)

type ItemShown = Pick<BotItem, 'status'> & Partial<Pick<BotItem, 'links'>>

export function botItemsForClient<T extends ItemShown>(
  items: readonly T[],
  ctx: WaitingReader
): T[] {
  const reachable = linksForTeammate(items, ctx)
  return readsWaiting(ctx)
    ? reachable
    : reachable.map((item) => (item.status === 'waiting' ? { ...item, status: 'working' } : item))
}

/** A teammate reaches only the agent shared with them, so another agent's linked item reads as one
 *  that can't be read. */
function linksForTeammate<T extends ItemShown>(items: readonly T[], ctx: WaitingReader): T[] {
  const share = actingTeammateOf(ctx)
  return items.map((item) =>
    share && item.links?.some((link) => link.kind === 'item')
      ? {
          ...item,
          links: item.links.map((link) =>
            link.kind === 'item' && link.item?.owner.botId !== share.botId
              ? { ...link, item: null }
              : link
          )
        }
      : item
  )
}

export function botItemCountsForClient(
  counts: Partial<Record<BotItemStatus, number>>,
  ctx: WaitingReader
): Partial<Record<BotItemStatus, number>> {
  if (readsWaiting(ctx) || counts.waiting === undefined) {
    return counts
  }
  const { waiting, ...rest } = counts
  return { ...rest, working: (rest.working ?? 0) + waiting }
}

/** Whether the client draws `wait_ended` events, which an older one draws blank. */
function readsCap(ctx: WaitingReader, cap: string): boolean {
  return ctx.clientKind === undefined || ctx.clientCapabilities?.includes(cap) === true
}

export function botItemEventsForClient(
  all: readonly BotItemEvent[],
  ctx: WaitingReader
): BotItemEvent[] {
  const withWaitEnded = readsCap(ctx, ITEM_WAIT_ENDED_CAPABILITY)
    ? all
    : all.filter((event) => event.kind !== 'wait_ended')
  const withReassign =
    !ctx.clientKind ||
    ctx.caller?.kind === 'desktop' ||
    (ctx.clientKind !== 'mobile' && readsCap(ctx, BOTS_ITEM_REASSIGN_CAPABILITY))
  const events = withReassign ? withWaitEnded : withWaitEnded.filter((e) => e.kind !== 'reassigned')
  return readsWaiting(ctx)
    ? [...events]
    : events.map((event) =>
        event.kind === 'status' && (event.data.from === 'waiting' || event.data.to === 'waiting')
          ? {
              ...event,
              data: { ...event.data, from: shown(event.data.from), to: shown(event.data.to) }
            }
          : event
      )
}

/** A status filter as such a client meant it: its In progress includes Waiting. */
export function botItemStatusesForClient(
  statuses: readonly BotItemStatus[],
  ctx: WaitingReader
): readonly BotItemStatus[] {
  return !readsWaiting(ctx) && statuses.includes('working') && !statuses.includes('waiting')
    ? [...statuses, 'waiting']
    : statuses
}
