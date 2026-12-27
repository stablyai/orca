// Plans crash-safe reverse-order tombstone and insert catch-up batches for Antigravity transcript drift.

import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '../../../shared/agent-session/journal/agent-session-journal-position'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  continuedOutsideNotice,
  continuedOutsideRecordId,
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  StaleHistoryError,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { buildAntigravityReconcileInsertMutations } from './antigravity-imported-turn-record'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { JournalPreviewKind } from '../../native-chat/agent-session-journal/items/journal-preview-item-projection'
import {
  MAX_RECONCILE_JOURNAL_ROWS,
  type AntigravityJournalView
} from './antigravity-transcript-journal-view'
import {
  antigravityRewindIsConfirmed,
  captureOptimisticJournalSnapshot,
  findRewoundTurnGroup,
  isContinuedOutsideDivider,
  isProtectedReconcileStatusRow,
  type AntigravityTranscriptTurn,
  type PositionedJournalItem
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

type TombstoneTarget = {
  itemId: string
  revision: number
  sequence: number
  sequenceIndex: number
  turnGroup: number
}

export type PlanAntigravityReconcileResult =
  | { kind: 'plans'; plans: HistoryCatchUpPlan[] }
  | {
      kind: 'cooldown'
      reason:
        | 'compact-transcript-cannot-delete'
        | 'journal-too-large'
        | 'plan-too-large'
        | 'unconfirmed-rewind'
    }

export async function planAntigravityReconcileBatches(input: {
  sessionId: string
  providerSessionId: string
  isFullTranscript: boolean
  baseline: AntigravityJournalView
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  matchedPrefix: number
  preservedTurnItemIds?: ReadonlySet<string>
  history: StructuredAgentSessionHistoryJournal
  signal: AbortSignal
  check: () => void
}): Promise<PlanAntigravityReconcileResult> {
  const { baseline, transcriptTurns, matchedPrefix, history, signal, check } = input
  const { journalTurns } = baseline
  const needsDeletion = matchedPrefix < journalTurns.length
  // Compact transcripts may have dropped earlier steps and cannot authorize deletions.
  if (needsDeletion && !input.isFullTranscript) {
    return { kind: 'cooldown', reason: 'compact-transcript-cannot-delete' }
  }
  if (
    needsDeletion &&
    !antigravityRewindIsConfirmed(journalTurns, transcriptTurns, matchedPrefix)
  ) {
    return { kind: 'cooldown', reason: 'unconfirmed-rewind' }
  }
  const plans: HistoryCatchUpPlan[] = []
  const tombstonedKeys = new Set<string>()

  try {
    // Plan group 1: tombstone rewound turns in reverse turn order so an interrupted batch never
    // leaves an earlier kept turn corrupted or an orphan assistant without its opener.
    if (needsDeletion) {
      const rewindStart = journalTurns[matchedPrefix]!.startPosition
      const lastKeptEnd =
        matchedPrefix > 0
          ? journalTurns[matchedPrefix - 1]!.endPosition
          : baseline.conversationFloorPosition
      const rewoundTurnIndexByTurnItemId = new Map<string, number>()
      const rewoundUserItemIds = new Set<string>()
      const rewoundTurnStarts: { index: number; startPosition: PositionedJournalItem }[] = []
      for (let index = matchedPrefix; index < journalTurns.length; index++) {
        const turn = journalTurns[index]!
        rewoundTurnStarts.push({ index, startPosition: turn.startPosition })
        if (turn.userItemId) {
          rewoundUserItemIds.add(turn.userItemId)
        }
        for (const turnItemId of turn.turnItemIds) {
          rewoundTurnIndexByTurnItemId.set(turnItemId, index)
        }
      }
      const keptTurnItemIds = new Set<string>()
      for (let i = 0; i < matchedPrefix; i++) {
        journalTurns[i]!.turnItemIds.forEach((id) => keptTurnItemIds.add(id))
      }
      input.preservedTurnItemIds?.forEach(
        (id) => !rewoundTurnIndexByTurnItemId.has(id) && keptTurnItemIds.add(id)
      )
      rewoundTurnStarts.sort((a, b) => compareAgentJournalItems(a.startPosition, b.startPosition))
      const turnGroupFor = (item: PositionedJournalItem, scopedTurnId?: string): number =>
        (scopedTurnId ? rewoundTurnIndexByTurnItemId.get(scopedTurnId) : undefined) ??
        findRewoundTurnGroup(rewoundTurnStarts, item, matchedPrefix)

      const toTombstone: TombstoneTarget[] = []
      let visited = 0
      let tooLarge = false
      const stop = new AbortController()
      const visitSignal = AbortSignal.any([signal, stop.signal])
      const tombstoneView = await captureOptimisticJournalSnapshot(
        history,
        async () => {
          try {
            await history.reads.visitItems(
              { kinds: ALL_RECONCILE_KINDS, outputs: 'preview', signal: visitSignal },
              (_key, sequence, body, _linkage, item) => {
                if (++visited > MAX_RECONCILE_JOURNAL_ROWS) {
                  tooLarge = true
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
                const scopedTurnId =
                  item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
                // Never delete a kept turn row or a row scoped to a kept turn unless it is a rewound turn's user opener.
                if (
                  !rewoundUserItemIds.has(item.itemId) &&
                  !rewoundTurnIndexByTurnItemId.has(item.itemId) &&
                  ((scopedTurnId !== undefined && keptTurnItemIds.has(scopedTurnId)) ||
                    keptTurnItemIds.has(item.itemId))
                ) {
                  return
                }
                const atOrAfterRewind = compareAgentJournalItems(item, rewindStart) >= 0
                const inRewoundTurn =
                  scopedTurnId !== undefined && rewoundTurnIndexByTurnItemId.has(scopedTurnId)
                const orphanDivider =
                  isContinuedOutsideDivider(body) &&
                  compareAgentJournalItems(item, rewindStart) < 0 &&
                  (lastKeptEnd === null || compareAgentJournalItems(item, lastKeptEnd) > 0)
                if (atOrAfterRewind || inRewoundTurn || orphanDivider) {
                  toTombstone.push({
                    itemId: item.itemId,
                    revision: item.revision,
                    sequence: item.sequence,
                    sequenceIndex: item.sequenceIndex ?? 0,
                    turnGroup: orphanDivider
                      ? matchedPrefix - 1
                      : turnGroupFor(
                          { sequence: item.sequence, sequenceIndex: item.sequenceIndex ?? 0 },
                          scopedTurnId
                        )
                  })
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
      check()
      if (tooLarge) {
        return { kind: 'cooldown', reason: 'journal-too-large' }
      }
      if (
        tombstoneView.physicalCursor.epoch !== baseline.physicalCursor.epoch ||
        tombstoneView.physicalCursor.sequence !== baseline.physicalCursor.sequence
      ) {
        throw new StaleHistoryError()
      }
      if (toTombstone.length > 0) {
        // Group by turn descending (newest turn first), and reverse chronologically within each turn.
        const byGroup = new Map<number, TombstoneTarget[]>()
        for (const target of toTombstone) {
          const list = byGroup.get(target.turnGroup) ?? []
          list.push(target)
          byGroup.set(target.turnGroup, list)
        }
        const tombstoneBatches = createHistoryCatchUpBatches(() => {})
        for (const group of [...byGroup.keys()].sort((a, b) => b - a)) {
          const entries: HistoryCatchUpBatchEntry[] = []
          for (const item of byGroup.get(group)!.sort((a, b) => compareAgentJournalItems(b, a))) {
            check()
            const identity = parseAgentJournalItemKey(item.itemId)
            if (!identity) {
              continue
            }
            tombstonedKeys.add(item.itemId)
            entries.push({
              mutation: { kind: 'tombstone', identity },
              expected: { canonicalItemId: item.itemId, revision: item.revision }
            })
          }
          if (entries.length === 0) {
            continue
          }
          if (entries.length > HISTORY_CATCH_UP_MAX_OPERATIONS) {
            // Decline rewinding a single turn that cannot be tombstoned atomically in one commit.
            return { kind: 'cooldown', reason: 'plan-too-large' }
          }
          tombstoneBatches.pushGroup(entries)
          await tombstoneBatches.pause()
        }
        if (tombstoneBatches.size > 0) {
          plans.push(
            ...(await tombstoneBatches.finish('antigravity-transcript-rewind', [
              baseline.physicalCursor.epoch,
              baseline.physicalCursor.sequence,
              input.providerSessionId
            ]))
          )
        }
      }
    }

    // Plan group 2: append post-rewind or externally-continued transcript steps in order.
    if (matchedPrefix < transcriptTurns.length) {
      const entriesToInsert = buildAntigravityReconcileInsertMutations(
        input.providerSessionId,
        transcriptTurns.slice(matchedPrefix)
      )
      if (entriesToInsert.length > 0) {
        const insertBatches = createHistoryCatchUpBatches(() => {})
        const hasKeptRows =
          baseline.hasRows &&
          (matchedPrefix > 0 || baseline.hasPriorConversation || baseline.contextFloorSequence > 0)
        const alreadyInExternalHistory =
          !needsDeletion &&
          matchedPrefix > 0 &&
          journalTurns[matchedPrefix - 1]?.importedOnly === true
        const legacyId = (sessionId: string, recordId: string) =>
          ({ provider: 'legacy', agent: 'antigravity', sessionId, recordId }) as const
        if (hasKeptRows && !alreadyInExternalHistory) {
          const dividerIdentity = legacyId(
            input.sessionId,
            continuedOutsideRecordId(entriesToInsert[0]!.mutation.identity.recordId)
          )
          const dividerKey = agentJournalItemKey(dividerIdentity)
          if (tombstonedKeys.has(dividerKey) || !(await history.reads.item(dividerKey))) {
            insertBatches.push({
              kind: 'item',
              identity: dividerIdentity,
              body: continuedOutsideNotice(false),
              turnScope: AGENT_JOURNAL_THREAD_SCOPE,
              ownerFence: 0
            })
          }
        }
        for (const { mutation, bodyDigest } of entriesToInsert) {
          check()
          const key = agentJournalItemKey(mutation.identity)
          const kept = !tombstonedKeys.has(key) ? baseline.keptStepRevisions.get(key) : undefined
          if (!kept) {
            insertBatches.push(mutation)
          } else {
            const nextDigest = bodyDigest ?? digestAntigravityText(JSON.stringify(mutation.body))
            if (kept.bodyDigest !== nextDigest) {
              insertBatches.revise(mutation, { canonicalItemId: key, revision: kept.revision })
            }
          }
          await insertBatches.pause()
        }
        if (insertBatches.size > 0) {
          plans.push(
            ...(await insertBatches.finish('antigravity-transcript-import', [
              baseline.physicalCursor.epoch,
              baseline.physicalCursor.sequence,
              input.providerSessionId,
              matchedPrefix
            ]))
          )
        }
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'too-large') {
      return { kind: 'cooldown', reason: 'plan-too-large' }
    }
    throw error
  }

  return { kind: 'plans', plans }
}
