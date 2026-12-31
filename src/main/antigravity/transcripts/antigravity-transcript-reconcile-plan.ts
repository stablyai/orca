// Plans crash-safe catch-up commits for Antigravity transcript drift: removals first, then additions.

import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '#shared/agent-session/journal/agent-session-journal-position'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { acpNamedTextKey } from '../../acp/timeline/acp-turn-messages'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import {
  continuedOutsideNotice,
  continuedOutsideRecordId,
  type HistoryCatchUpPlan
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { buildAntigravityReconcileInsertMutations } from './antigravity-imported-turn-record'
import type { AntigravityJournalView } from './antigravity-transcript-journal-view'
import {
  digestAntigravityText,
  extractAntigravityMessageText
} from './antigravity-transcript-prompt-digests'
import {
  planAntigravityRewind,
  type AntigravityRewindPlan
} from './antigravity-transcript-rewind-plan'
import {
  antigravityRewindIsConfirmed,
  type AntigravityJournalTurn,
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

type PlanAntigravityReconcileResult =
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

type DiscardedStep = NonNullable<AntigravityTranscriptTurn['discarded']>[number]
type DiscardRow = { itemId: string; revision: number }
type DiscardInput = Omit<
  AntigravityReconcilePlanInput,
  'isFullTranscript' | 'signal' | 'preservedTurnItemIds'
> & {
  settledTurnItemId?: string
}

async function nativeDiscardRows(
  input: DiscardInput,
  turn: AntigravityJournalTurn,
  step: DiscardedStep
): Promise<DiscardRow[]> {
  const { sessionId, providerSessionId, baseline, settledTurnItemId } = input
  const scheme = createLegacyProviderTimelineIdentityScheme({ agent: 'antigravity', sessionId })
  const read = async (channel: 'assistant' | 'reasoning', recordId = step.recordId) => {
    const messageId = recordId.replace('step:', 'step-')
    const key = agentJournalItemKey(
      scheme.item({
        namespace: providerSessionId,
        thread: providerSessionId,
        family: 'item',
        key: { source: 'provider', value: acpNamedTextKey(messageId, channel) }
      })
    )
    const row = await input.history.reads.item(key)
    input.check()
    if (
      row?.itemId !== key ||
      row.body.kind !== 'message' ||
      row.body.role !== channel ||
      row.turnScope?.kind !== 'turn' ||
      !isRootAgentJournalItem(row) ||
      !turn.turnItemIds.has(row.turnScope.turnItemId) ||
      (settledTurnItemId && row.turnScope.turnItemId !== settledTurnItemId) ||
      row.sequence <= baseline.contextFloorSequence ||
      (baseline.conversationFloorPosition &&
        compareAgentJournalItems(row, baseline.conversationFloorPosition) <= 0)
    ) {
      return null
    }
    return {
      itemId: row.itemId,
      revision: row.revision,
      body: row.body,
      turnItemId: row.turnScope.turnItemId
    }
  }
  const reply = await read('assistant')
  if (!reply) {
    return []
  }
  // Rewinds can reuse step numbers. Never remove a different answer under the same key.
  const { text, hasNonText } = extractAntigravityMessageText(reply.body)
  if (hasNonText || !text || text !== step.fullText) {
    return []
  }
  // The journal may have missed the later answer; then this attempt is all it has.
  if (!(await read('assistant', step.replacedBy))) {
    return []
  }
  const rows: DiscardRow[] = [reply]
  const reasoning = await read('reasoning')
  if (reasoning?.turnItemId === reply.turnItemId) {
    rows.push(reasoning)
  }
  const boundary = baseline.replyBoundaries?.get(reply.itemId)
  if (boundary) {
    rows.push(boundary)
  }
  return rows
}

/** A retry changes one step inside a kept turn, so a whole-turn rewind would lose native rows. */
export async function planDiscardedAttempts(input: DiscardInput): Promise<HistoryCatchUpPlan[]> {
  const { baseline, providerSessionId, matchedPrefix, settledTurnItemId } = input
  const batches = createHistoryCatchUpBatches(() => {})
  for (let index = 0; index < matchedPrefix; index++) {
    const discarded = input.transcriptTurns[index]!.discarded
    if (!discarded) {
      continue
    }
    const turn = baseline.journalTurns[index]!
    if (settledTurnItemId && (turn.importedOnly || !turn.turnItemIds.has(settledTurnItemId))) {
      continue
    }
    for (const step of discarded) {
      input.check()
      if (turn.importedOnly) {
        const imported = {
          provider: 'legacy',
          agent: 'antigravity',
          sessionId: providerSessionId
        } as const
        const identity = { ...imported, recordId: step.recordId }
        const canonicalItemId = agentJournalItemKey(identity)
        const kept = baseline.keptStepRevisions.get(canonicalItemId)
        const answerKey = agentJournalItemKey({ ...imported, recordId: step.replacedBy })
        if (kept?.bodyDigest === step.bodyDigest && baseline.keptStepRevisions.has(answerKey)) {
          batches.revise(
            { kind: 'tombstone', identity },
            { canonicalItemId, revision: kept.revision }
          )
        }
      } else {
        const rows = await nativeDiscardRows(input, turn, step)
        if (!rows.length) {
          continue
        }
        batches.pushGroup(
          rows.map(({ itemId, revision }) => ({
            mutation: { kind: 'tombstone', identity: parseAgentJournalItemKey(itemId)! },
            expected: { canonicalItemId: itemId, revision }
          }))
        )
      }
      await batches.pause()
    }
  }
  const { epoch, sequence } = baseline.physicalCursor
  return batches.size
    ? batches.finish('antigravity-transcript-discard', [epoch, sequence, providerSessionId])
    : []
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
    const discarded = input.isFullTranscript ? await planDiscardedAttempts(input) : []
    const additions = await planTranscriptAdditions(input, rewind.removedKeys)
    return { kind: 'plans', plans: [...discarded, ...rewind.plans, ...additions] }
  } catch (error) {
    if (error instanceof Error && error.message === 'too-large') {
      return { kind: 'cooldown', reason: 'plan-too-large' }
    }
    throw error
  }
}
