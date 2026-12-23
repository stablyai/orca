import type { Event as WatcherEvent } from '@parcel/watcher'
import { MAX_BUFFERED_FILE_WATCH_EVENTS } from '../../../../shared/file-watch/filesystem-watch-event-buffer'
import { WATCH_BATCH_LEADING_MS } from '../../../../shared/file-watch/filesystem-watch-batch-window'
import type {
  WatcherProcessDeliveryOptions,
  WatcherProcessEvent
} from '../watcher-process/parcel-watcher-process-protocol'

export const MAX_BATCHED_WATCHER_EVENTS = MAX_BUFFERED_FILE_WATCH_EVENTS

export const BATCHED_WATCHER_DELIVERY: WatcherProcessDeliveryOptions = {
  maxEventsPerBatch: MAX_BATCHED_WATCHER_EVENTS,
  hostBatchMs: WATCH_BATCH_LEADING_MS
}

/** Marks a batch that holds an early message; coalescing rebuilds the events without their mark. */
export function earlyMark(events: readonly WatcherProcessEvent[]): { early?: true } {
  return events.some((event) => event.early) ? { early: true } : {}
}

export type WatcherEventBatchState = {
  events: WatcherEvent[]
  overflowed: boolean
}

export function appendWatcherEvents(
  batchEvents: WatcherEvent[],
  incomingEvents: WatcherEvent[]
): void {
  // Deletion storms can exceed V8's argument limit if spread into push.
  for (const event of incomingEvents) {
    batchEvents.push(event)
  }
}

export function queueWatcherEvents(
  batch: WatcherEventBatchState,
  incomingEvents: WatcherEvent[]
): void {
  if (batch.overflowed) {
    return
  }

  if (batch.events.length + incomingEvents.length > MAX_BATCHED_WATCHER_EVENTS) {
    // Once overflow requires a conservative refresh, retaining individual paths only wastes memory.
    batch.events = []
    batch.overflowed = true
    return
  }

  appendWatcherEvents(batch.events, incomingEvents)
}
