// Helpers that read committed item transitions and settled worker facts from local Orca stores.
import type { Bot } from '../../shared/bot-types'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { BOT_ITEM_STATUSES, type BotItemStatus } from '../../shared/bots/bot-items'
import {
  dispatchItemUid,
  dispatchStarterBotId,
  lineageAncestors
} from '../bots/bot-item-dispatch-facts'
import type { BotItemsRemote } from '../bots/bot-items-ops'
import { botTurnAudienceOf } from '../bots/bot-turn-audience'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import {
  resolveSettledWorkerOutcome,
  type OrcaItemStatusTransition,
  type OrcaWorkerSettlement
} from './orca-lifecycle-trigger-match'

export type LifecycleItemsStore = Pick<BotItemsRemote, 'get' | 'eventsBefore' | 'linksTo'>

const MAX_SEEN_ENTRIES = 10_000
const RECENT_ITEM_EVENTS_LIMIT = 10

export function rememberBounded<T>(seen: Set<T>, key: T): void {
  seen.add(key)
  if (seen.size > MAX_SEEN_ENTRIES) {
    const oldest = seen.values().next().value
    if (oldest !== undefined) {
      seen.delete(oldest)
    }
  }
}

function isBotItemStatus(value: unknown): value is BotItemStatus {
  return typeof value === 'string' && BOT_ITEM_STATUSES.some((status) => status === value)
}

function parseTimestamp(iso: string | null | undefined, fallback: number): number {
  if (!iso) {
    return fallback
  }
  const parsed = Date.parse(exposeUtcTimestamp(iso) ?? iso)
  return Number.isFinite(parsed) ? parsed : fallback
}

function parseAgentFromStartOptions(raw: string | null | undefined): string | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' &&
      parsed !== null &&
      'agent' in parsed &&
      typeof parsed.agent === 'string' &&
      parsed.agent.trim().length > 0
      ? parsed.agent
      : null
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

export async function readUnseenItemTransitions(params: {
  store: LifecycleItemsStore
  uid: string
  botsById: ReadonlyMap<string, Bot>
  chatTitle: (chatId: string) => string | null
  earliestCreatedAt: number
  seenEventIds: Set<number>
}): Promise<OrcaItemStatusTransition[]> {
  const { store, uid, botsById, chatTitle, earliestCreatedAt, seenEventIds } = params
  const item = await store.get(uid)
  if (!item) {
    return []
  }
  const events = await store.eventsBefore(uid, 0, RECENT_ITEM_EVENTS_LIMIT)
  const ownerBotName = botsById.get(item.ownerBotId)?.name ?? item.ownerBotId
  const resolvedChatTitle = chatTitle(item.chatId) ?? item.source.title
  const transitions: OrcaItemStatusTransition[] = []

  for (const event of events) {
    if (seenEventIds.has(event.id) || event.kind !== 'status') {
      continue
    }
    const fromStatus = event.data.from
    const toStatus = event.data.to
    rememberBounded(seenEventIds, event.id)
    if (
      !isBotItemStatus(fromStatus) ||
      !isBotItemStatus(toStatus) ||
      fromStatus === toStatus ||
      event.createdAt < earliestCreatedAt
    ) {
      continue
    }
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
      closeNote: typeof event.data.note === 'string' ? event.data.note : item.closeNote,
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
  rememberBounded(seenSettlements, dedupeKey)
  if (occurredAt < earliestCreatedAt) {
    return null
  }
  const store = await itemsStore()
  const itemNumbers = await resolveLinkedItemNumbers(store, db, dispatchId)
  const task = db.getTask(dispatch.task_id)
  return {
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
}
