// WeakMap projection memos and in-flight coalescers shared across concurrent session subscribers.
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { QueuePublication } from '../native-chat/agent-session-wire/delivery/structured-agent-session-queued-publication'
import { awaitWithAbort } from './bot-item-owner-batch-queue'

type ProjectedMemoEntry<T> = {
  botsList: readonly Pick<Bot, 'id' | 'name'>[]
  projected: T
}

type InFlightProjectionEntry<T> = {
  botsList: readonly Pick<Bot, 'id' | 'name'>[]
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
  ProjectedMemoEntry<readonly AgentJournalRenderItem[]>
>()
const inFlightNoteItemsProjection = new WeakMap<
  readonly AgentJournalRenderItem[],
  InFlightProjectionEntry<readonly AgentJournalRenderItem[]>
>()

function readWeakProjectionMemo<T extends object>(
  map: WeakMap<T, ProjectedMemoEntry<T>>,
  key: T,
  botsList: readonly Pick<Bot, 'id' | 'name'>[]
): T | null {
  const entry = map.get(key)
  return entry && entry.botsList === botsList ? entry.projected : null
}

async function coalesceWeakProjection<T extends object>(
  map: WeakMap<T, InFlightProjectionEntry<T>>,
  key: T,
  botsList: readonly Pick<Bot, 'id' | 'name'>[],
  compute: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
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
  try {
    const settled = signal ? await awaitWithAbort(entry.promise, signal) : await entry.promise
    return settled ?? key
  } finally {
    entry.waiters = Math.max(0, entry.waiters - 1)
    if (entry.waiters === 0) {
      entry.abort.abort()
    }
  }
}

export function readProjectedQueueMemo(
  publication: QueuePublication,
  botsList: readonly Pick<Bot, 'id' | 'name'>[]
): QueuePublication | null {
  return readWeakProjectionMemo(projectedQueueByPublication, publication, botsList)
}

export function writeProjectedQueueMemo(
  publication: QueuePublication,
  botsList: readonly Pick<Bot, 'id' | 'name'>[],
  projected: QueuePublication
): void {
  projectedQueueByPublication.set(publication, { botsList, projected })
}

export function hasActiveQueueProjection(
  publication: QueuePublication,
  botsList: readonly Pick<Bot, 'id' | 'name'>[]
): boolean {
  const entry = inFlightQueueProjection.get(publication)
  return Boolean(entry && entry.botsList === botsList && !entry.abort.signal.aborted)
}

/** Coalesce concurrent cold subscribers projecting the exact same canonical QueuePublication. */
export function coalesceQueueProjection(
  publication: QueuePublication,
  botsList: readonly Pick<Bot, 'id' | 'name'>[],
  compute: (signal: AbortSignal) => Promise<QueuePublication>,
  signal?: AbortSignal
): Promise<QueuePublication> {
  return coalesceWeakProjection(inFlightQueueProjection, publication, botsList, compute, signal)
}

export function readProjectedNoteItemsMemo(
  items: readonly AgentJournalRenderItem[],
  botsList: readonly Pick<Bot, 'id' | 'name'>[]
): readonly AgentJournalRenderItem[] | null {
  return readWeakProjectionMemo(projectedNoteItemsByList, items, botsList)
}

export function writeProjectedNoteItemsMemo(
  items: readonly AgentJournalRenderItem[],
  botsList: readonly Pick<Bot, 'id' | 'name'>[],
  projected: readonly AgentJournalRenderItem[]
): void {
  projectedNoteItemsByList.set(items, { botsList, projected })
}

/** Coalesce concurrent subscribers projecting legacy notes on the same canonical items array. */
export function coalesceNoteItemsProjection(
  items: readonly AgentJournalRenderItem[],
  botsList: readonly Pick<Bot, 'id' | 'name'>[],
  compute: (signal: AbortSignal) => Promise<readonly AgentJournalRenderItem[]>,
  signal?: AbortSignal
): Promise<readonly AgentJournalRenderItem[]> {
  return coalesceWeakProjection(inFlightNoteItemsProjection, items, botsList, compute, signal)
}
