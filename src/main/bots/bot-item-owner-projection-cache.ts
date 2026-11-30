// WeakMap projection memos and in-flight coalescers shared across concurrent session subscribers.
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { QueuePublication } from '../native-chat/agent-session-wire/delivery/structured-agent-session-queued-publication'
import { awaitWithAbort } from './bot-item-owner-batch-queue'
import { isLegacyNoteMissingOwner } from './bot-item-owner-store-lookup'

type BotsList = readonly Pick<Bot, 'id' | 'name'>[]

type ProjectedMemoEntry<T> = {
  botsList: BotsList | null
  projected: T
}

type InFlightProjectionEntry<T> = {
  botsList: BotsList | null
  promise: Promise<T>
  abort: AbortController
  waiters: number
}

const projectedQueueByPublication = new WeakMap<
  QueuePublication,
  ProjectedMemoEntry<QueuePublication>
>()
const inFlightQueueProjection = new WeakMap<
  QueuePublication,
  InFlightProjectionEntry<QueuePublication>
>()
const projectedNoteItemsByList = new WeakMap<
  readonly AgentJournalRenderItem[],
  ProjectedMemoEntry<AgentJournalRenderItem[]>
>()
const inFlightNoteItemsProjection = new WeakMap<
  AgentJournalRenderItem[],
  InFlightProjectionEntry<AgentJournalRenderItem[]>
>()
const projectedNoteItemByRow = new WeakMap<
  AgentJournalRenderItem,
  ProjectedMemoEntry<AgentJournalRenderItem>
>()

function readWeakProjectionMemo<T extends object>(
  map: WeakMap<T, ProjectedMemoEntry<T>>,
  key: T,
  botsList: BotsList
): T | null {
  const entry = map.get(key)
  return entry && (entry.botsList === null || entry.botsList === botsList) ? entry.projected : null
}

async function coalesceWeakProjection<T extends object>(
  map: WeakMap<T, InFlightProjectionEntry<T>>,
  key: T,
  botsList: BotsList | null,
  compute: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return key
  }
  let entry = map.get(key)
  if (!entry || entry.botsList !== botsList || entry.abort.signal.aborted) {
    const abort = new AbortController()
    const created: InFlightProjectionEntry<T> = {
      botsList,
      abort,
      waiters: 0,
      promise: Promise.resolve(key)
    }
    created.promise = compute(abort.signal).finally(() => {
      if (map.get(key) === created) {
        map.delete(key)
      }
    })
    map.set(key, created)
    entry = created
  }
  entry.waiters++
  let released = false
  const releaseWaiter = () => {
    if (released) {
      return
    }
    released = true
    entry.waiters = Math.max(0, entry.waiters - 1)
    if (entry.waiters === 0) {
      entry.abort.abort()
    }
  }
  signal?.addEventListener('abort', releaseWaiter, { once: true })
  try {
    const settled = signal ? await awaitWithAbort(entry.promise, signal) : await entry.promise
    return settled ?? key
  } finally {
    signal?.removeEventListener('abort', releaseWaiter)
    releaseWaiter()
  }
}

export function readProjectedQueueMemo(
  publication: QueuePublication,
  botsList: BotsList
): QueuePublication | null {
  return readWeakProjectionMemo(projectedQueueByPublication, publication, botsList)
}

export function writeProjectedQueueMemo(
  publication: QueuePublication,
  botsList: BotsList,
  projected: QueuePublication
): void {
  projectedQueueByPublication.set(publication, { botsList, projected })
}

export function hasActiveQueueProjection(
  publication: QueuePublication,
  botsList: BotsList
): boolean {
  const entry = inFlightQueueProjection.get(publication)
  return Boolean(entry && entry.botsList === botsList && !entry.abort.signal.aborted)
}

/** Coalesce concurrent cold subscribers projecting the exact same canonical QueuePublication. */
export function coalesceQueueProjection(
  publication: QueuePublication,
  botsList: BotsList,
  compute: (signal: AbortSignal) => Promise<QueuePublication>,
  signal?: AbortSignal
): Promise<QueuePublication> {
  return coalesceWeakProjection(inFlightQueueProjection, publication, botsList, compute, signal)
}

/** Reuse cached per-array or per-row note projections across subscribers without reading the bot catalog unless an entry actually needs it. */
export function readCachedNoteItemsProjection(
  items: AgentJournalRenderItem[],
  readBots: () => BotsList
): AgentJournalRenderItem[] | null {
  let cachedBots: BotsList | undefined
  const getBots = (): BotsList => {
    cachedBots ??= readBots()
    return cachedBots
  }
  const arrayEntry = projectedNoteItemsByList.get(items)
  if (arrayEntry && (arrayEntry.botsList === null || arrayEntry.botsList === getBots())) {
    return arrayEntry.projected
  }
  let changed = false
  let next: AgentJournalRenderItem[] | null = null
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!isLegacyNoteMissingOwner(item)) {
      continue
    }
    const rowEntry = projectedNoteItemByRow.get(item)
    if (!rowEntry || (rowEntry.botsList !== null && rowEntry.botsList !== getBots())) {
      return null
    }
    if (rowEntry.projected !== item) {
      if (!next) {
        next = items.slice()
      }
      next[i] = rowEntry.projected
      changed = true
    }
  }
  const result = changed && next ? next : items
  projectedNoteItemsByList.set(items, { botsList: cachedBots ?? null, projected: result })
  return result
}

/** Record per-row and per-array note projections so fresh subscriber arrays sharing cached rows skip store/catalog work. */
export function writeCachedNoteItemsProjection(
  items: AgentJournalRenderItem[],
  projected: AgentJournalRenderItem[],
  noteBotIds: ReadonlyMap<AgentJournalRenderItem['body'], string | null>,
  botsList: BotsList | null
): void {
  let allResolved = true
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!isLegacyNoteMissingOwner(item)) {
      continue
    }
    if (!noteBotIds.has(item.body)) {
      allResolved = false
      continue
    }
    const resolvedBotId = noteBotIds.get(item.body)
    projectedNoteItemByRow.set(item, {
      botsList: resolvedBotId ? botsList : null,
      projected: projected[i] ?? item
    })
  }
  if (allResolved) {
    projectedNoteItemsByList.set(items, { botsList, projected })
  }
}

/** Coalesce concurrent subscribers projecting legacy notes on the same canonical items array. */
export function coalesceNoteItemsProjection(
  items: AgentJournalRenderItem[],
  compute: (signal: AbortSignal) => Promise<AgentJournalRenderItem[]>,
  signal?: AbortSignal
): Promise<AgentJournalRenderItem[]> {
  return coalesceWeakProjection(inFlightNoteItemsProjection, items, null, compute, signal)
}
