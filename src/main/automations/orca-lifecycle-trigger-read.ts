// Helpers that read committed item transitions and settled worker facts from local Orca stores.
import type { Bot } from '../../shared/bot-types'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { isOrcaItemClosedStatus } from '../../shared/automation-orca-triggers'
import { BOT_ITEM_STATUSES, type BotItemStatus } from '../../shared/bots/bot-items'
import {
  dispatchItemUid,
  dispatchStarterBotId,
  lineageAncestors
} from '../bots/bot-item-dispatch-facts'
import type { BotItemsRemote } from '../bots/bot-items-ops'
import type { BotItemEventRecord } from '../bots/bot-items-schema'
import { botTurnAudienceOf } from '../bots/bot-turn-audience'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import {
  resolveSettledWorkerOutcome,
  type OrcaItemStatusTransition,
  type OrcaWorkerSettlement
} from './orca-lifecycle-trigger-match'

export type LifecycleItemsStore = Pick<
  BotItemsRemote,
  'get' | 'events' | 'eventsBefore' | 'linksTo'
>

const MAX_SEEN_ENTRIES = 10_000
const ITEM_EVENTS_PAGE_SIZE = 50

export function rememberBounded<T>(seen: Set<T>, key: T): void {
  seen.add(key)
  if (seen.size > MAX_SEEN_ENTRIES) {
    const oldest = seen.values().next().value
    if (oldest !== undefined) {
      seen.delete(oldest)
    }
  }
}

export function rememberBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_SEEN_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

function isBotItemStatus(value: unknown): value is BotItemStatus {
  return typeof value === 'string' && BOT_ITEM_STATUSES.some((status) => status === value)
}

function parseTimestamp(iso: string | null | undefined, fallback: number): number {
  const parsed = iso ? Date.parse(exposeUtcTimestamp(iso) ?? iso) : Number.NaN
  return Number.isFinite(parsed) ? parsed : fallback
}

function parseAgentFromStartOptions(raw: string | null | undefined): string | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    const agent =
      typeof parsed === 'object' && parsed !== null && 'agent' in parsed ? parsed.agent : null
    return typeof agent === 'string' && agent.trim().length > 0 ? agent : null
  } catch {
    return null
  }
}

function parseActsForAccounts(raw: string | null | undefined): readonly string[] | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stamped from BotRequestAsker[] at dispatch creation.
    const audience = botTurnAudienceOf(parsed as BotRequestAsker[])
    return audience.kind === 'teammates' ? audience.people.map((person) => person.accountId) : null
  } catch {
    return null
  }
}

async function readUnseenItemEventRecords(
  store: LifecycleItemsStore,
  uid: string,
  lastSeenId: number | undefined,
  earliestCreatedAt: number,
  pageSize: number
): Promise<{ events: BotItemEventRecord[]; newestEventId: number | null }> {
  if (lastSeenId !== undefined) {
    const events: BotItemEventRecord[] = []
    let afterId = lastSeenId
    while (true) {
      const page = await store.events(uid, afterId, pageSize)
      if (page.length === 0) {
        break
      }
      events.push(...page)
      const nextAfterId = page.at(-1)!.id
      if (page.length < pageSize || nextAfterId <= afterId) {
        afterId = Math.max(afterId, nextAfterId)
        break
      }
      afterId = nextAfterId
    }
    return { events, newestEventId: afterId }
  }

  const pages: BotItemEventRecord[][] = []
  let beforeId = 0
  let newestEventId: number | null = null
  while (true) {
    const page = await store.eventsBefore(uid, beforeId, pageSize)
    if (page.length === 0) {
      break
    }
    if (newestEventId === null) {
      newestEventId = page.at(-1)!.id
    }
    pages.push(page)
    const nextBeforeId = page[0]!.id
    if (
      page.length < pageSize ||
      (beforeId !== 0 && nextBeforeId >= beforeId) ||
      page.every((entry) => entry.createdAt < earliestCreatedAt)
    ) {
      break
    }
    beforeId = nextBeforeId
  }
  return { events: pages.toReversed().flat(), newestEventId }
}

export async function readUnseenItemTransitions(params: {
  store: LifecycleItemsStore
  uid: string
  botsById: ReadonlyMap<string, Bot>
  chatTitle: (chatId: string) => string | null
  earliestCreatedAt: number
  seenEventIds: Set<number>
  itemCursors: Map<string, number>
  pageSize?: number
}): Promise<OrcaItemStatusTransition[]> {
  const { store, uid, botsById, chatTitle, earliestCreatedAt, seenEventIds, itemCursors } = params
  const pageSize = params.pageSize ?? ITEM_EVENTS_PAGE_SIZE
  const item = await store.get(uid)
  if (!item) {
    return []
  }
  const lastSeenId = itemCursors.get(uid)
  if (lastSeenId !== undefined && item.lastEventId <= lastSeenId) {
    return []
  }
  const { events, newestEventId } = await readUnseenItemEventRecords(
    store,
    uid,
    lastSeenId,
    earliestCreatedAt,
    pageSize
  )
  const cursor = newestEventId ?? (item.lastEventId > 0 ? item.lastEventId : null)
  if (cursor !== null) {
    rememberBoundedMap(itemCursors, uid, cursor)
  }
  const ownerBotName = botsById.get(item.ownerBotId)?.name ?? item.ownerBotId
  const resolvedChatTitle = chatTitle(item.chatId) ?? item.source.title
  const transitions: OrcaItemStatusTransition[] = []

  for (const event of events) {
    if (seenEventIds.has(event.id) || event.kind !== 'status') {
      continue
    }
    const { from: fromStatus, to: toStatus, note } = event.data
    rememberBounded(seenEventIds, event.id)
    if (
      !isBotItemStatus(fromStatus) ||
      !isBotItemStatus(toStatus) ||
      fromStatus === toStatus ||
      event.createdAt < earliestCreatedAt
    ) {
      continue
    }
    const closeNote =
      typeof note === 'string' ? note : isOrcaItemClosedStatus(toStatus) ? item.closeNote : null
    transitions.push({
      eventId: event.id,
      itemUid: item.uid,
      itemNumber: item.number,
      title: item.title,
      ownerBotId: item.ownerBotId,
      ownerBotName,
      actsForAccounts: item.actsForAccounts,
      fromStatus,
      toStatus,
      closeNote,
      chatId: item.chatId,
      chatTitle: resolvedChatTitle,
      occurredAt: event.createdAt
    })
  }
  return transitions
}

async function resolveLinkedItemNumbers(
  store: LifecycleItemsStore | null,
  db: OrchestrationDb,
  dispatchId: string
): Promise<number[]> {
  if (!store) {
    return []
  }
  const uids = new Set<string>()
  const originUid = dispatchItemUid(db, dispatchId)
  if (originUid) {
    uids.add(originUid)
  }
  const ancestors = lineageAncestors(db, dispatchId)
  if (ancestors.length > 0) {
    const links = await store.linksTo('dispatch', ancestors)
    for (const link of links) {
      uids.add(link.itemUid)
    }
  }
  if (uids.size === 0) {
    return []
  }
  const numbers: number[] = []
  for (const uid of uids) {
    const item = await store.get(uid)
    if (item) {
      numbers.push(item.number)
    }
  }
  return [...new Set(numbers)].sort((a, b) => a - b)
}

export async function readUnseenWorkerSettlement(params: {
  db: OrchestrationDb
  dispatchId: string
  bots: readonly Bot[]
  itemsStore: () => LifecycleItemsStore | null | Promise<LifecycleItemsStore | null>
  earliestCreatedAt: number
  seenSettlements: Set<string>
  now: () => number
}): Promise<OrcaWorkerSettlement | null> {
  const { db, dispatchId, bots, itemsStore, earliestCreatedAt, seenSettlements, now } = params
  const dispatch = db.getDispatchContextById(dispatchId)
  const worker = db.getWorkerDispatch(dispatchId)
  const outcome = resolveSettledWorkerOutcome(dispatch, worker)
  if (!dispatch || !outcome) {
    return null
  }
  const dedupeKey = `${dispatchId}:${outcome}`
  if (seenSettlements.has(dedupeKey)) {
    return null
  }
  const occurredAt = parseTimestamp(dispatch.completed_at ?? worker?.updated_at, now())
  if (occurredAt < earliestCreatedAt) {
    rememberBounded(seenSettlements, dedupeKey)
    return null
  }
  const store = await itemsStore()
  const itemNumbers = await resolveLinkedItemNumbers(store, db, dispatchId)
  const task = db.getTask(dispatch.task_id)
  const settlement: OrcaWorkerSettlement = {
    dispatchId,
    taskId: dispatch.task_id,
    outcome,
    title: task?.display_name ?? task?.task_title ?? null,
    agent: parseAgentFromStartOptions(worker?.start_options),
    itemNumbers,
    starterBotId: dispatchStarterBotId(db, dispatchId, bots),
    actsForAccounts: parseActsForAccounts(dispatch.acts_for),
    reason: dispatch.last_failure ?? worker?.last_error ?? null,
    result: task?.result ?? null,
    worktreeId: worker?.worktree_id ?? null,
    occurredAt
  }
  rememberBounded(seenSettlements, dedupeKey)
  return settlement
}
