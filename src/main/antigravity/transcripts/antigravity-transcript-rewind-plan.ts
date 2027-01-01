// Plans the removal of journal turns the transcript no longer has, safe to interrupt between commits.

import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '#shared/agent-session/journal/agent-session-journal-position'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  StaleHistoryError,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { JournalPreviewKind } from '../../native-chat/agent-session-journal/items/journal-preview-item-projection'
import { MAX_RECONCILE_JOURNAL_ROWS } from './antigravity-transcript-journal-rows'
import type { AntigravityReconcilePlanInput } from './antigravity-transcript-reconcile-plan'
import {
  captureOptimisticJournalSnapshot,
  findRewoundTurnGroup,
  isContinuedOutsideDivider,
  isProtectedReconcileStatusRow
} from './antigravity-transcript-turn-matching'

const ALL_RECONCILE_KINDS: readonly JournalPreviewKind[] = [
  'message',
  'turn',
  'tool-call',
  'diff',
  'approval',
  'question',
  'status'
]

type JournalRow = Pick<
  AgentJournalRenderItem,
  'itemId' | 'revision' | 'sequence' | 'sequenceIndex' | 'turnScope'
>

type RewoundRow = {
  itemId: string
  revision: number
  sequence: number
  sequenceIndex: number
  /** The journal turn it goes with: a turn leaves in one commit. */
  turnIndex: number
}

export type AntigravityRewindPlan =
  | { kind: 'plans'; plans: HistoryCatchUpPlan[]; removedKeys: ReadonlySet<string> }
  | { kind: 'cooldown'; reason: 'journal-too-large' | 'plan-too-large' }

/** Finds the rewound turn a journal row leaves with; null for a row that stays. */
function createRewoundTurnFinder({
  baseline,
  matchedPrefix,
  preservedTurnItemIds
}: AntigravityReconcilePlanInput): (row: JournalRow, body: AgentJournalItemBody) => number | null {
  const { journalTurns } = baseline
  const rewindStart = journalTurns[matchedPrefix]!.startPosition
  const lastKeptEnd =
    matchedPrefix > 0
      ? journalTurns[matchedPrefix - 1]!.endPosition
      : baseline.conversationFloorPosition

  const rewoundIndexByTurnItemId = new Map<string, number>()
  const rewoundUserItemIds = new Set<string>()
  const rewoundStarts = journalTurns.slice(matchedPrefix).map((turn, offset) => {
    const index = matchedPrefix + offset
    if (turn.userItemId) {
      rewoundUserItemIds.add(turn.userItemId)
    }
    turn.turnItemIds.forEach((id) => rewoundIndexByTurnItemId.set(id, index))
    return { index, startPosition: turn.startPosition }
  })
  rewoundStarts.sort((a, b) => compareAgentJournalItems(a.startPosition, b.startPosition))

  const keptTurnItemIds = new Set(
    journalTurns.slice(0, matchedPrefix).flatMap((turn) => [...turn.turnItemIds])
  )
  preservedTurnItemIds?.forEach(
    (id) => !rewoundIndexByTurnItemId.has(id) && keptTurnItemIds.add(id)
  )

  return (row, body) => {
    const turnItemId = row.turnScope?.kind === 'turn' ? row.turnScope.turnItemId : undefined
    // Never delete a kept turn row or a row scoped to a kept turn unless it is a rewound turn's user opener.
    if (
      !rewoundUserItemIds.has(row.itemId) &&
      !rewoundIndexByTurnItemId.has(row.itemId) &&
      ((turnItemId !== undefined && keptTurnItemIds.has(turnItemId)) ||
        keptTurnItemIds.has(row.itemId))
    ) {
      return null
    }
    const scopedIndex =
      turnItemId === undefined ? undefined : rewoundIndexByTurnItemId.get(turnItemId)
    if (compareAgentJournalItems(row, rewindStart) < 0) {
      const orphanDivider =
        isContinuedOutsideDivider(body) &&
        (lastKeptEnd === null || compareAgentJournalItems(row, lastKeptEnd) > 0)
      if (orphanDivider) {
        return matchedPrefix - 1
      }
      if (scopedIndex === undefined) {
        return null
      }
    }
    return scopedIndex ?? findRewoundTurnGroup(rewoundStarts, row, matchedPrefix)
  }
}

/** Reads the rows to remove from the journal the baseline was read from; null when it is too large. */
async function readRewoundRows(
  input: AntigravityReconcilePlanInput
): Promise<readonly RewoundRow[] | null> {
  const { baseline, history, signal } = input
  const rewoundTurnOf = createRewoundTurnFinder(input)
  const rows: RewoundRow[] = []
  let visited = 0
  const stop = new AbortController()
  const snapshot = await captureOptimisticJournalSnapshot(
    history,
    async () => {
      try {
        await history.reads.visitItems(
          {
            kinds: ALL_RECONCILE_KINDS,
            outputs: 'preview',
            signal: AbortSignal.any([signal, stop.signal])
          },
          (_key, sequence, body, _linkage, item) => {
            if (++visited > MAX_RECONCILE_JOURNAL_ROWS) {
              stop.abort()
              return
            }
            if (
              sequence <= baseline.contextFloorSequence ||
              baseline.queuedSubmissionIds.has(item.itemId) ||
              isProtectedReconcileStatusRow(body)
            ) {
              return
            }
            const turnIndex = rewoundTurnOf(item, body)
            if (turnIndex !== null) {
              const { itemId, revision, sequenceIndex = 0 } = item
              rows.push({ itemId, revision, sequence: item.sequence, sequenceIndex, turnIndex })
            }
          }
        )
      } catch (error) {
        if (!stop.signal.aborted || signal.aborted) {
          throw error
        }
      }
      return {}
    },
    signal
  )
  input.check()
  if (stop.signal.aborted) {
    return null
  }
  if (
    snapshot.physicalCursor.epoch !== baseline.physicalCursor.epoch ||
    snapshot.physicalCursor.sequence !== baseline.physicalCursor.sequence
  ) {
    throw new StaleHistoryError()
  }
  return rows
}

/**
 * Removes the newest turn first, and each turn from its end, so an interrupted run never leaves
 * an earlier kept turn corrupted or an orphan assistant without its opener.
 */
export async function planAntigravityRewind(
  input: AntigravityReconcilePlanInput
): Promise<AntigravityRewindPlan> {
  const rows = await readRewoundRows(input)
  if (!rows) {
    return { kind: 'cooldown', reason: 'journal-too-large' }
  }
  const rowsByTurn = Map.groupBy(rows, (row) => row.turnIndex)
  const removedKeys = new Set<string>()
  const batches = createHistoryCatchUpBatches(() => {})
  for (const [, turnRows] of [...rowsByTurn].sort(([a], [b]) => b - a)) {
    const entries: HistoryCatchUpBatchEntry[] = []
    for (const row of turnRows.sort((a, b) => compareAgentJournalItems(b, a))) {
      input.check()
      const identity = parseAgentJournalItemKey(row.itemId)
      if (identity) {
        removedKeys.add(row.itemId)
        entries.push({
          mutation: { kind: 'tombstone', identity },
          expected: { canonicalItemId: row.itemId, revision: row.revision }
        })
      }
    }
    if (entries.length === 0) {
      continue
    }
    if (entries.length > HISTORY_CATCH_UP_MAX_OPERATIONS) {
      // Decline rewinding a single turn that cannot be removed in one commit.
      return { kind: 'cooldown', reason: 'plan-too-large' }
    }
    batches.pushGroup(entries)
    await batches.pause()
  }
  if (batches.size === 0) {
    return { kind: 'plans', plans: [], removedKeys }
  }
  const { epoch, sequence } = input.baseline.physicalCursor
  const head = [epoch, sequence, input.providerSessionId]
  const plans = await batches.finish('antigravity-transcript-rewind', head)
  return { kind: 'plans', plans, removedKeys }
}
