// Plans crash-safe catch-up commits for Antigravity transcript drift: removals first, then additions.

import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  continuedOutsideNotice,
  continuedOutsideRecordId,
  type HistoryCatchUpPlan
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { buildAntigravityReconcileInsertMutations } from './antigravity-imported-turn-record'
import type { AntigravityJournalView } from './antigravity-transcript-journal-view'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import {
  planAntigravityRewind,
  type AntigravityRewindPlan
} from './antigravity-transcript-rewind-plan'
import {
  antigravityRewindIsConfirmed,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

export type AntigravityReconcilePlanInput = {
  sessionId: string
  providerSessionId: string
  isFullTranscript: boolean
  baseline: AntigravityJournalView
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  /** How many turns the journal and the transcript have in common from the start. */
  matchedPrefix: number
  preservedTurnItemIds?: ReadonlySet<string>
  history: StructuredAgentSessionHistoryJournal
  signal: AbortSignal
  check: () => void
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

/** The first added row follows Orca's own conversation, so a divider says it came from outside. */
function needsContinuedOutsideDivider({
  baseline,
  matchedPrefix
}: AntigravityReconcilePlanInput): boolean {
  const { journalTurns } = baseline
  const hasKeptRows =
    baseline.hasRows &&
    (matchedPrefix > 0 || baseline.hasPriorConversation || baseline.contextFloorSequence > 0)
  const continuesImportedTurn =
    matchedPrefix === journalTurns.length &&
    matchedPrefix > 0 &&
    journalTurns[matchedPrefix - 1]?.importedOnly === true
  return hasKeptRows && !continuesImportedTurn
}

/** Adds the transcript's turns past the common ones, in order. */
async function planTranscriptAdditions(
  input: AntigravityReconcilePlanInput,
  removedKeys: ReadonlySet<string>
): Promise<HistoryCatchUpPlan[]> {
  const { baseline, providerSessionId, matchedPrefix, history, check } = input
  const steps = buildAntigravityReconcileInsertMutations(
    providerSessionId,
    input.transcriptTurns.slice(matchedPrefix)
  )
  if (steps.length === 0) {
    return []
  }
  const batches = createHistoryCatchUpBatches(() => {})
  if (needsContinuedOutsideDivider(input)) {
    const identity = {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: input.sessionId,
      recordId: continuedOutsideRecordId(steps[0]!.mutation.identity.recordId)
    } as const
    const key = agentJournalItemKey(identity)
    if (removedKeys.has(key) || !(await history.reads.item(key))) {
      batches.push({
        kind: 'item',
        identity,
        body: continuedOutsideNotice(false),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        ownerFence: 0
      })
    }
  }
  for (const { mutation, bodyDigest } of steps) {
    check()
    const key = agentJournalItemKey(mutation.identity)
    const kept = removedKeys.has(key) ? undefined : baseline.keptStepRevisions.get(key)
    if (!kept) {
      batches.push(mutation)
    } else if (
      kept.bodyDigest !== (bodyDigest ?? digestAntigravityText(JSON.stringify(mutation.body)))
    ) {
      batches.revise(mutation, { canonicalItemId: key, revision: kept.revision })
    }
    await batches.pause()
  }
  if (batches.size === 0) {
    return []
  }
  const { epoch, sequence } = baseline.physicalCursor
  const head = [epoch, sequence, providerSessionId, matchedPrefix]
  return await batches.finish('antigravity-transcript-import', head)
}

export async function planAntigravityReconcileBatches(
  input: AntigravityReconcilePlanInput
): Promise<PlanAntigravityReconcileResult> {
  const { transcriptTurns, matchedPrefix } = input
  const { journalTurns } = input.baseline
  const rewinds = matchedPrefix < journalTurns.length
  // Compact transcripts may have dropped earlier steps and cannot authorize deletions.
  if (rewinds && !input.isFullTranscript) {
    return { kind: 'cooldown', reason: 'compact-transcript-cannot-delete' }
  }
  if (rewinds && !antigravityRewindIsConfirmed(journalTurns, transcriptTurns, matchedPrefix)) {
    return { kind: 'cooldown', reason: 'unconfirmed-rewind' }
  }
  try {
    const rewind: AntigravityRewindPlan = rewinds
      ? await planAntigravityRewind(input)
      : { kind: 'plans', plans: [], removedKeys: new Set() }
    if (rewind.kind === 'cooldown') {
      return rewind
    }
    const additions = await planTranscriptAdditions(input, rewind.removedKeys)
    return { kind: 'plans', plans: [...rewind.plans, ...additions] }
  } catch (error) {
    if (error instanceof Error && error.message === 'too-large') {
      return { kind: 'cooldown', reason: 'plan-too-large' }
    }
    throw error
  }
}
