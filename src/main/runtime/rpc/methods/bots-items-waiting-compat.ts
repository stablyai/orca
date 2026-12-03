// Remove when every supported release reads Waiting (BOTS_ITEM_WAITING_CAPABILITY).
// A client from before Waiting drops an item whose status it can't parse, so it is shown that item,
// its counts and its moves as In progress, the status it had before Waiting existed.
import {
  ITEM_WAIT_ENDED_CAPABILITY,
  BOTS_ITEM_PRIORITY_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import type { BotItem, BotItemEvent, BotItemStatus } from '../../../../shared/bots/bot-items'
import type { RpcContext } from '../core'

type WaitingReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsWaiting(ctx: WaitingReader): boolean {
  // An in-process or local-socket caller is this build; only a negotiated client can predate it.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(BOTS_ITEM_WAITING_CAPABILITY) === true
  )
}

const shown = (status: unknown): unknown => (status === 'waiting' ? 'working' : status)

export function botItemsForClient<T extends Pick<BotItem, 'status'>>(
  items: readonly T[],
  ctx: WaitingReader
): T[] {
  return readsWaiting(ctx)
    ? [...items]
    : items.map((item) => (item.status === 'waiting' ? { ...item, status: 'working' } : item))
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
function readsWaitEnded(ctx: WaitingReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(ITEM_WAIT_ENDED_CAPABILITY) === true
  )
}

/** Whether the client labels `fields.priority` on `edited` events; older clients fall back to "title". */
export function readsPriority(ctx: WaitingReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(BOTS_ITEM_PRIORITY_CAPABILITY) === true
  )
}

function withoutPriorityField(event: BotItemEvent): BotItemEvent | null {
  if (event.kind !== 'edited') {
    return event
  }
  const fields = event.data.fields
  if (typeof fields !== 'object' || fields === null || !('priority' in fields)) {
    return event
  }
  const rest = Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'priority'))
  return Object.keys(rest).length === 0 ? null : { ...event, data: { ...event.data, fields: rest } }
}

export function botItemEventsForClient(
  all: readonly BotItemEvent[],
  ctx: WaitingReader
): BotItemEvent[] {
  const waitFiltered = readsWaitEnded(ctx)
    ? all
    : all.filter((event) => event.kind !== 'wait_ended')
  const events = readsPriority(ctx)
    ? waitFiltered
    : waitFiltered.flatMap((event) => {
        const cleaned = withoutPriorityField(event)
        return cleaned ? [cleaned] : []
      })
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
