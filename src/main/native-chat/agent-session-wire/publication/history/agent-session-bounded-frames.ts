import { withForkMarker, type ForkMarker } from './agent-session-fork-marker'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import type { AgentSessionSubscribeEvent } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionBackgroundTaskState } from '../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  boundedFrameItem,
  boundProjectedRows,
  optionalRowOwnerBytes,
  stripOptionalRowOwnersFromItems
} from './agent-session-bounded-frame-item'
import { boundedQueuePublication } from '../subscribers/agent-session-bounded-queue'
import { emptyAgentSessionBatch } from '../subscribers/agent-session-empty-batch'
import {
  BOUNDED_FRAME_CONTENT_BUDGET_BYTES,
  type HistoryReader
} from './agent-session-history-page-bounds'
import { agentJournalItemForWire, CLIENT_HISTORY_READER } from './agent-session-item-wire-form'
import { jsonBytes, shortenJsonStringsToFit } from './json-string-shortening'
import type { QueuePublication } from '../../delivery/structured-agent-session-queued-publication'
// Fit phone bridge limits by splitting queue/roster lists into side batches.
// Omit slash commands because phones read them through agentSession.options.

const BOUNDED_FRAME_READER: HistoryReader = {
  wireForm: 'bounded',
  form: (item) => boundedFrameItem(agentJournalItemForWire(item)),
  budgetBytes: BOUNDED_FRAME_CONTENT_BUDGET_BYTES
}

/** How a subscriber's rows are read, and so how its pages are sized. */
export function subscriberHistoryReader(subscriber: {
  boundedFrames: boolean
  readForkMarker?: () => ForkMarker | undefined
  readHistorySnapshot?: HistoryReader['snapshot']
  readQueueSourceIds?: HistoryReader['queueSourceIds']
  stopped?: AbortSignal
}): HistoryReader {
  const reader = subscriber.boundedFrames ? BOUNDED_FRAME_READER : CLIENT_HISTORY_READER
  return withForkMarker(
    {
      ...reader,
      ...(subscriber.readHistorySnapshot
        ? {
            snapshot: subscriber.readHistorySnapshot,
            queueSourceIds: subscriber.readQueueSourceIds
          }
        : {}),
      ...(subscriber.stopped ? { signal: subscriber.stopped } : {})
    },
    subscriber.readForkMarker
  )
}

/** Omit oversized metadata rather than exceeding the envelope; readers treat absence as unspecified. */
const BOUNDED_FRAME_LATEST_TURN_BYTES = 8 * 1024
const BOUNDED_FRAME_ACTIVITY_BYTES = 2 * 1024

type HistoryFrame = Exclude<AgentSessionSubscribeEvent, { type: 'end' }>
type BatchFrame = Extract<AgentSessionSubscribeEvent, { type: 'batch' }>
type SideFields = Pick<
  BatchFrame,
  'queuedMessages' | 'queuePause' | 'nextQueuedMessageId' | 'backgroundTasks'
>

function within(value: unknown, maxBytes: number): boolean {
  return value === null || jsonBytes(value) <= maxBytes
}

/** Side frames must name the cursor after history is applied. */
function cursorAfter(event: HistoryFrame): AgentJournalCursor {
  return event.type === 'batch'
    ? event.batch.cursor
    : (event.page.liveCursor ?? event.page.window.nextCursor)
}

/** Remove side lists and oversized metadata before attaching separately budgeted fields. */
function boundedHistoryFrame(event: HistoryFrame): HistoryFrame {
  const { backgroundTasks: _backgroundTasks, activity, ...rest } = event
  const frame = {
    ...rest,
    ...(activity !== undefined && within(activity, BOUNDED_FRAME_ACTIVITY_BYTES)
      ? { activity }
      : {})
  }
  if (frame.type === 'batch') {
    const { actionablePromptIds, ...batchFields } = frame
    const bounded =
      actionablePromptIds === undefined ||
      within(actionablePromptIds, BOUNDED_FRAME_LATEST_TURN_BYTES)
        ? frame
        : batchFields
    const { latestTurn, ...batch } = bounded
    return latestTurn === undefined || within(latestTurn, BOUNDED_FRAME_LATEST_TURN_BYTES)
      ? bounded
      : batch
  }
  const { actionablePromptIds, ...pageFields } = frame.page
  const boundedPage =
    actionablePromptIds === undefined ||
    within(actionablePromptIds, BOUNDED_FRAME_LATEST_TURN_BYTES)
      ? frame.page
      : pageFields
  const { latestTurn, ...page } = boundedPage
  return latestTurn === undefined || within(latestTurn, BOUNDED_FRAME_LATEST_TURN_BYTES)
    ? { ...frame, page: boundedPage }
    : { ...frame, page }
}

function isEmptyBatch(frame: HistoryFrame): frame is BatchFrame {
  return (
    frame.type === 'batch' &&
    frame.batch.items.length === 0 &&
    frame.batch.removedItemIds.length === 0 &&
    frame.batch.submissions.length === 0
  )
}

/** Discard older rows from the least informative lists first; incomplete signals omissions. */
function withoutOlderRows(state: AgentSessionBackgroundTaskState): AgentSessionBackgroundTaskState {
  let fitted = state
  for (const list of ['settledTasks', 'children', 'tasks'] as const) {
    while (
      (fitted[list]?.length ?? 0) > 0 &&
      jsonBytes(fitted) > BOUNDED_FRAME_CONTENT_BUDGET_BYTES
    ) {
      const rows = fitted[list] ?? []
      fitted = { ...fitted, [list]: rows.slice(Math.ceil(rows.length / 2)), incomplete: true }
    }
  }
  return fitted
}

function boundedBackgroundTasks(
  state: AgentSessionBackgroundTaskState | null
): AgentSessionBackgroundTaskState | null {
  if (state === null) {
    return null
  }
  return (
    shortenJsonStringsToFit(state, BOUNDED_FRAME_CONTENT_BUDGET_BYTES) ??
    shortenJsonStringsToFit(withoutOlderRows(state), BOUNDED_FRAME_CONTENT_BUDGET_BYTES) ?? {
      state: state.state,
      incomplete: true
    }
  )
}

type BoundedSideLists = {
  queued: QueuePublication | undefined
  backgroundTasks: AgentSessionBackgroundTaskState | null | undefined
}

/** Batches whose rows were each sized as they were formed and sum within the budget. */
const fittingBatches = new WeakSet<object>()
const measuredBatchBytes = new WeakMap<object, number>()

/** Marks a batch built from rows already sized to fit together, so it is not measured again. */
export function markBoundedBatchFits<T extends object>(batch: T): T {
  fittingBatches.add(batch)
  return batch
}

/** Reserve for the outer JSON-RPC subscription envelope around a bounded snapshot/reset frame. */
const BOUNDED_SNAPSHOT_ENVELOPE_RESERVE_BYTES = 16 * 1024

/** True when projected metadata added to a bounded snapshot/reset fits inside the exact remaining non-row headroom without re-serializing unchanged rows. */
export function fitsBoundedSnapshotProjection(
  original: Extract<AgentSessionSubscribeEvent, { type: 'snapshot' | 'reset' }>,
  projected: Extract<AgentSessionSubscribeEvent, { type: 'snapshot' | 'reset' }>
): boolean {
  const nonRowBytes = jsonBytes(
    boundedHistoryFrame({ ...original, page: { ...original.page, items: [], submissions: [] } })
  )
  const maxDeltaBytes =
    MOBILE_BRIDGE_MAX_FRAME_BYTES -
    BOUNDED_SNAPSHOT_ENVELOPE_RESERVE_BYTES -
    BOUNDED_FRAME_CONTENT_BUDGET_BYTES -
    nonRowBytes
  if (maxDeltaBytes <= 0) {
    return false
  }
  const before = original.page.items
  const after = projected.page.items
  let addedBytes = 0
  for (let i = 0; i < after.length; i++) {
    const nextItem = after[i]
    if (!nextItem || nextItem === before[i]) {
      continue
    }
    addedBytes +=
      nextItem.body.kind === 'bot-item-note' && nextItem.body.owner !== undefined
        ? jsonBytes({ owner: nextItem.body.owner }) + 2
        : jsonBytes(nextItem)
    if (addedBytes > maxDeltaBytes) {
      return false
    }
  }
  return true
}

/** Enforce both per-row 72 KiB and snapshot aggregate bounds on projected subscribe metadata without re-serializing unchanged rows. */
export function boundProjectedSubscribeEvent(
  original: AgentSessionSubscribeEvent,
  projected: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (projected === original) {
    return original
  }
  if (original.type === 'batch' && projected.type === 'batch') {
    const rows = boundProjectedRows(original.batch.items, projected.batch.items)
    const candidate = rows.changed
      ? { ...projected, batch: { ...projected.batch, items: [...rows.items] } }
      : projected
    let addedBytes = 0
    for (let i = 0; i < candidate.batch.items.length; i++) {
      const nextItem = candidate.batch.items[i]
      if (nextItem && nextItem !== original.batch.items[i]) {
        addedBytes += optionalRowOwnerBytes(nextItem)
      }
    }
    const originalBytes = jsonBytes(original.batch)
    if (originalBytes + addedBytes <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
      markBoundedBatchFits(candidate.batch)
      return candidate
    }
    if (originalBytes <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
      markBoundedBatchFits(original.batch)
      return original
    }
    measuredBatchBytes.set(candidate.batch, originalBytes + addedBytes)
    return candidate
  }
  if (
    (original.type === 'snapshot' || original.type === 'reset') &&
    (projected.type === 'snapshot' || projected.type === 'reset')
  ) {
    const rows = boundProjectedRows(original.page.items, projected.page.items)
    const candidate = rows.changed
      ? { ...projected, page: { ...projected.page, items: [...rows.items] } }
      : projected
    return fitsBoundedSnapshotProjection(original, candidate) ? candidate : original
  }
  return projected
}

/** Send history first, then side lists; reuse empty history batches for the first list. */
export function boundedFrames(
  event: AgentSessionSubscribeEvent,
  side: BoundedSideLists,
  previousCursor?: AgentJournalCursor,
  ownerStripped = false
): AgentSessionSubscribeEvent[] {
  if (event.type === 'end') {
    return [event]
  }
  let frameEvent: Exclude<AgentSessionSubscribeEvent, { type: 'end' }> = event
  if (event.type === 'batch' && !fittingBatches.has(event.batch)) {
    const batchBytes = measuredBatchBytes.get(event.batch) ?? jsonBytes(event.batch)
    if (batchBytes > BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
      let activeBatch = event.batch
      if (!ownerStripped) {
        const { items: strippedItems, savedBytes } = stripOptionalRowOwnersFromItems(
          event.batch.items
        )
        if (savedBytes > 0) {
          activeBatch = { ...event.batch, items: strippedItems }
          if (batchBytes - savedBytes <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
            markBoundedBatchFits(activeBatch)
            return boundedFrames({ ...event, batch: activeBatch }, side, previousCursor, true)
          }
        }
      }
      const { items, submissions, removedItemIds } = activeBatch
      if (items.length + submissions.length + removedItemIds.length > 1) {
        const split = <T>(values: T[], first: boolean): T[] => {
          const middle = Math.ceil(values.length / 2)
          return first ? values.slice(0, middle) : values.slice(middle)
        }
        const half = (first: boolean): BatchFrame => ({
          ...event,
          batch: {
            cursor: first ? (previousCursor ?? activeBatch.cursor) : activeBatch.cursor,
            items: split(items, first),
            submissions: split(submissions, first),
            removedItemIds: split(removedItemIds, first)
          }
        })
        return [
          ...boundedFrames(
            half(true),
            { queued: undefined, backgroundTasks: undefined },
            previousCursor,
            true
          ),
          ...boundedFrames(half(false), side, previousCursor, true)
        ]
      }
      if (items.length === 1) {
        const fitted = boundedFrameItem({ item: items[0], bytes: jsonBytes(items[0]) }).item
        if (fitted !== items[0]) {
          activeBatch = { ...activeBatch, items: [fitted] }
        }
      }
      if (activeBatch !== event.batch) {
        frameEvent = { ...event, batch: activeBatch }
      }
    }
  }
  const lists: SideFields[] = [
    ...(side.queued === undefined ? [] : [boundedQueuePublication(side.queued)]),
    ...(side.backgroundTasks === undefined
      ? []
      : [{ backgroundTasks: boundedBackgroundTasks(side.backgroundTasks) }])
  ]
  const history = boundedHistoryFrame(frameEvent)
  const carrier = (fields: SideFields): BatchFrame => ({
    type: 'batch',
    sessionId: frameEvent.sessionId,
    batch: emptyAgentSessionBatch(cursorAfter(frameEvent)),
    ...(frameEvent.fence === undefined ? {} : { fence: frameEvent.fence }),
    ...(frameEvent.hostNow === undefined ? {} : { hostNow: frameEvent.hostNow }),
    ...fields
  })
  if (lists.length > 0 && isEmptyBatch(history)) {
    const [first, ...others] = lists
    return [{ ...history, ...first }, ...others.map(carrier)]
  }
  return [history, ...lists.map(carrier)]
}
