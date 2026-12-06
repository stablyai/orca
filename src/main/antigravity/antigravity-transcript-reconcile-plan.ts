// Plans crash-safe reverse-order tombstone and insert catch-up batches for Antigravity transcript drift.

import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '../../shared/agent-session/journal/agent-session-journal-position'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  continuedOutsideNotice,
  continuedOutsideRecordId,
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { JournalPreviewKind } from '../native-chat/agent-session-journal/journal-preview-item-projection'
import {
  MAX_RECONCILE_JOURNAL_ROWS,
  type AntigravityJournalView
} from './antigravity-transcript-journal-view'
import {
  captureOptimisticJournalSnapshot,
  findRewoundTurnGroup,
  isContinuedOutsideDivider,
  isProtectedReconcileStatusRow,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'
import { readTombstoneRevisions } from './antigravity-transcript-tombstone-revisions'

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
      reason: 'compact-transcript-cannot-delete' | 'journal-too-large' | 'plan-too-large'
    }

export async function planAntigravityReconcileBatches(input: {
  sessionId: string
  providerSessionId: string
  isFullTranscript: boolean
  baseline: AntigravityJournalView
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  matchedPrefix: number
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
      const keptTurnItemIds = new Set<string>()
      for (let index = 0; index < matchedPrefix; index++) {
        for (const turnItemId of journalTurns[index]!.turnItemIds) {
          keptTurnItemIds.add(turnItemId)
        }
      }
      const rewoundTurnIndexByTurnItemId = new Map<string, number>()
      const rewoundUserItemIds = new Set<string>()
      const rewoundTurnStarts: {
        index: number
        startPosition: (typeof journalTurns)[number]['startPosition']
      }[] = []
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
      rewoundTurnStarts.sort((a, b) => compareAgentJournalItems(a.startPosition, b.startPosition))
      const turnGroupFor = (
        item: { sequence: number; sequenceIndex: number },
        scopedTurnId?: string
      ): number =>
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
                // Never delete a row scoped to a kept turn unless it is a rewound turn's user opener.
                if (
                  !rewoundUserItemIds.has(item.itemId) &&
                  scopedTurnId !== undefined &&
                  keptTurnItemIds.has(scopedTurnId)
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
          await readTombstoneRevisions(history, tooLarge ? [] : toTombstone, signal)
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
        throw new Error('stale-history')
      }
      if (toTombstone.length > 0) {
        // Group by turn descending (newest turn first), and reverse chronologically within each turn.
        const byGroup = new Map<number, TombstoneTarget[]>()
        for (const target of toTombstone) {
          const list = byGroup.get(target.turnGroup)
          if (list) {
            list.push(target)
          } else {
            byGroup.set(target.turnGroup, [target])
          }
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
      const stepsToInsert = transcriptTurns
        .slice(matchedPrefix)
        .flatMap((turn) => (turn.user ? [turn.user, ...turn.assistants] : turn.assistants))
      if (stepsToInsert.length > 0) {
        const insertBatches = createHistoryCatchUpBatches(() => {})
        const hasKeptRows =
          baseline.hasRows &&
          (matchedPrefix > 0 || baseline.hasPriorConversation || baseline.contextFloorSequence > 0)
        if (hasKeptRows) {
          const dividerIdentity = {
            provider: 'legacy',
            agent: 'antigravity',
            sessionId: input.sessionId,
            recordId: continuedOutsideRecordId(stepsToInsert[0]!.recordId)
          } as const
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
        for (const step of stepsToInsert) {
          check()
          const identity = {
            provider: 'legacy',
            agent: 'antigravity',
            sessionId: input.providerSessionId,
            recordId: step.recordId
          } as const
          const key = agentJournalItemKey(identity)
          const kept = !tombstonedKeys.has(key) ? baseline.keptStepRevisions.get(key) : undefined
          const mutation = {
            kind: 'item' as const,
            identity,
            body: step.body,
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            ownerFence: 0,
            ...(step.observedAt !== undefined ? { observedAt: step.observedAt } : {}),
            ...(step.role === 'user' ? { echoOf: null } : {})
          }
          if (!kept) {
            insertBatches.push(mutation)
          } else if (kept.bodyDigest !== step.bodyDigest) {
            insertBatches.revise(mutation, { canonicalItemId: key, revision: kept.revision })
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
