import { withForkMarker, type ForkMarker } from './agent-session-fork-marker'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionSubscribeEvent } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionBackgroundTaskState } from '../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  trimAgentChildWorkWorkflowAgents,
  withoutAgentChildWorkWorkflows
} from '../../../../../shared/agent-status/child-work/agent-status-child-work-workflow'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { boundedFrameItem } from './agent-session-bounded-frame-item'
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

export const BOUNDED_FRAME_READER: HistoryReader = {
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

/** A run tree gives way before any row does: to its failed agents, its phase counts, then entirely. */
const SMALLER_RUN_TREES = [
  (views: AgentChildWorkView[]) => trimAgentChildWorkWorkflowAgents(views, { perPhase: 0 }),
  // Phase counts alone still say what failed.
  (views: AgentChildWorkView[]) =>
    views.map((view) =>
      view.workflow ? { ...view, workflow: { ...view.workflow, agents: [] } } : view
    ),
  withoutAgentChildWorkWorkflows<AgentChildWorkView>
]

function withSmallerRunTrees(
  state: AgentSessionBackgroundTaskState,
  smaller: (views: AgentChildWorkView[]) => AgentChildWorkView[]
): AgentSessionBackgroundTaskState {
  return {
    ...state,
    ...(state.children ? { children: smaller(state.children) } : {}),
    ...(state.finishedRuns ? { finishedRuns: smaller(state.finishedRuns) } : {})
  }
}

/** Discard older rows from the least informative lists first; incomplete signals omitted running
 *  work, so dropping ended runs never sets it. */
function withoutOlderRows(state: AgentSessionBackgroundTaskState): AgentSessionBackgroundTaskState {
  let fitted = state
  for (const list of ['finishedRuns', 'settledTasks', 'children', 'tasks'] as const) {
    while (
      (fitted[list]?.length ?? 0) > 0 &&
      jsonBytes(fitted) > BOUNDED_FRAME_CONTENT_BUDGET_BYTES
    ) {
      const rows = fitted[list] ?? []
      fitted = {
        ...fitted,
        [list]: rows.slice(Math.ceil(rows.length / 2)),
        ...(list === 'finishedRuns' ? {} : { incomplete: true as const })
      }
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
  let smallest = state
  for (const smaller of [undefined, ...SMALLER_RUN_TREES]) {
    smallest = smaller ? withSmallerRunTrees(state, smaller) : state
    const fitted = shortenJsonStringsToFit(smallest, BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
    if (fitted) {
      return fitted
    }
  }
  return (
    shortenJsonStringsToFit(withoutOlderRows(smallest), BOUNDED_FRAME_CONTENT_BUDGET_BYTES) ?? {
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

/** Marks a batch built from rows already sized to fit together, so it is not measured again. */
export function markBoundedBatchFits<T extends object>(batch: T): T {
  fittingBatches.add(batch)
  return batch
}

/** Split an over-budget batch into two smaller halves, or null when one entry remains. */
function splitOversizedBatch(
  event: BatchFrame,
  previousCursor: AgentJournalCursor | undefined
): [BatchFrame, BatchFrame] | null {
  const { items, submissions, removedItemIds } = event.batch
  const firstCursor = previousCursor ?? event.batch.cursor
  if (items.length > 1 || submissions.length > 1 || removedItemIds.length > 1) {
    const split = <T>(values: T[], first: boolean): T[] => {
      const middle = Math.ceil(values.length / 2)
      return first ? values.slice(0, middle) : values.slice(middle)
    }
    const half = (first: boolean): BatchFrame => ({
      ...event,
      batch: {
        cursor: first ? firstCursor : event.batch.cursor,
        items: split(items, first),
        submissions: split(submissions, first),
        removedItemIds: split(removedItemIds, first)
      }
    })
    return [half(true), half(false)]
  }
  if (items.length + submissions.length + removedItemIds.length <= 1) {
    return null
  }
  if (items.length > 0) {
    return [
      { ...event, batch: { cursor: firstCursor, items, submissions: [], removedItemIds: [] } },
      { ...event, batch: { cursor: event.batch.cursor, items: [], submissions, removedItemIds } }
    ]
  }
  return [
    { ...event, batch: { cursor: firstCursor, items: [], submissions, removedItemIds: [] } },
    { ...event, batch: { cursor: event.batch.cursor, items: [], submissions: [], removedItemIds } }
  ]
}

/** Bound an indivisible over-budget batch entry in place so frame splitting always terminates. */
function boundAtomicBatch(event: BatchFrame): BatchFrame {
  const { items, submissions } = event.batch
  if (items.length === 1) {
    return {
      ...event,
      batch: { ...event.batch, items: [BOUNDED_FRAME_READER.form(items[0]!).item] }
    }
  }
  if (submissions.length === 1) {
    const envelopeBytes = jsonBytes({ ...event.batch, submissions: [] })
    const budget = Math.max(0, BOUNDED_FRAME_CONTENT_BUDGET_BYTES - envelopeBytes)
    const fitted = shortenJsonStringsToFit(submissions[0]!, budget)
    if (fitted) {
      return { ...event, batch: { ...event.batch, submissions: [fitted] } }
    }
  }
  return event
}

/** Send history first, then side lists; reuse empty history batches for the first list. */
export function boundedFrames(
  event: AgentSessionSubscribeEvent,
  side: BoundedSideLists,
  previousCursor?: AgentJournalCursor
): AgentSessionSubscribeEvent[] {
  if (event.type === 'end') {
    return [event]
  }
  let frameEvent: HistoryFrame = event
  if (
    frameEvent.type === 'batch' &&
    !fittingBatches.has(frameEvent.batch) &&
    jsonBytes(frameEvent.batch) > BOUNDED_FRAME_CONTENT_BUDGET_BYTES
  ) {
    const halves = splitOversizedBatch(frameEvent, previousCursor)
    if (halves) {
      return [
        ...boundedFrames(
          halves[0],
          { queued: undefined, backgroundTasks: undefined },
          previousCursor
        ),
        ...boundedFrames(halves[1], side, previousCursor)
      ]
    }
    frameEvent = boundAtomicBatch(frameEvent)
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
