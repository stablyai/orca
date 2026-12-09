// Aligns hidden context-only transcript turns and plans in-place revisions for imported legacy steps.

import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '../../shared/agent-session/journal/agent-session-journal-position'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { legacyItemBody } from '../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import type { HistoryCatchUpPlan } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { DecodedAntigravityReconcileRecord } from '../native-chat/transcript-decoding/transcript-line-decoders-antigravity'
import type { AntigravityJournalView } from './antigravity-transcript-journal-view'
import {
  digestAntigravityText,
  extractAntigravityMessageText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import {
  antigravityUserPromptsMatch,
  findAntigravityReconcileMatchedPrefix,
  withoutUnrecordedAntigravitySteers,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn,
  type DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'

export type LegacyAntigravityStepIdentity = {
  readonly provider: 'legacy'
  readonly agent: 'antigravity'
  readonly sessionId: string
  readonly recordId: string
}

export type MatchedImportedStepRevision = {
  step: DecodedAntigravityStep
  identity: LegacyAntigravityStepIdentity
  key: string
  revision: number
}

function buildTurnFromAssistants(
  user: DecodedAntigravityStep | null,
  assistants: readonly DecodedAntigravityStep[]
): AntigravityTranscriptTurn {
  const join = (pick: (step: DecodedAntigravityStep) => string) =>
    normalizeAntigravityText(assistants.map(pick).filter(Boolean).join('\n'))
  const fullAssist = join((step) => step.fullText)
  const boundedAssist = join((step) => step.boundedText)
  return {
    user,
    assistants: [...assistants],
    hasAssistText: fullAssist.length > 0 || boundedAssist.length > 0,
    fullAssistDigest: fullAssist.length > 0 ? digestAntigravityText(fullAssist) : null,
    boundedAssistDigest: boundedAssist.length > 0 ? digestAntigravityText(boundedAssist) : null
  }
}

export function buildDecodedAntigravityStep(
  decoded: DecodedAntigravityReconcileRecord,
  altFullText: string | undefined
): { step: DecodedAntigravityStep; serializedBytes: number } | null {
  const isUser = decoded.hidden === true || decoded.message.role === 'user'
  if (!decoded.hidden && decoded.message.role !== 'user' && decoded.message.role !== 'assistant') {
    return null
  }
  const fullText = normalizeAntigravityText(decoded.rawText)
  if (decoded.hidden && fullText.length === 0) {
    return null
  }
  const body = decoded.hidden
    ? { kind: 'message' as const, role: 'user' as const, blocks: [] }
    : legacyItemBody(decoded.message, LEGACY_IMPORT_BLOCK_LIMITS)
  const serializedBody = decoded.hidden ? '' : JSON.stringify(body)
  const observedAt = decoded.hidden ? decoded.timestamp : decoded.message.timestamp
  const step: DecodedAntigravityStep = {
    recordId: decoded.recordId,
    role: isUser ? 'user' : 'assistant',
    body,
    bodyDigest: decoded.hidden ? '' : digestAntigravityText(serializedBody),
    fullText,
    boundedText: decoded.hidden ? '' : extractAntigravityMessageText(body).text,
    ...(decoded.hidden ? { hidden: true } : {}),
    ...(altFullText !== undefined ? { altFullText } : {}),
    ...(observedAt != null ? { observedAt } : {})
  }
  return { step, serializedBytes: Buffer.byteLength(serializedBody, 'utf8') }
}

export function legacyAntigravityStepIdentity(
  providerSessionId: string,
  recordId: string
): LegacyAntigravityStepIdentity {
  return {
    provider: 'legacy',
    agent: 'antigravity',
    sessionId: providerSessionId,
    recordId
  }
}

export function antigravityImportedStepMutation(
  providerSessionId: string,
  step: DecodedAntigravityStep
) {
  const identity = legacyAntigravityStepIdentity(providerSessionId, step.recordId)
  return {
    identity,
    key: agentJournalItemKey(identity),
    mutation: {
      kind: 'item' as const,
      identity,
      body: step.body,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      ownerFence: 0,
      ...(step.observedAt !== undefined ? { observedAt: step.observedAt } : {}),
      ...(step.role === 'user' ? { echoOf: null } : {})
    }
  }
}

/**
 * Keeps hidden context-only user turns when the journal has a matching user turn (preventing
 * native-turn rewinds), while collapsing unmatched hidden turns to mirror imported history.
 */
export function alignHiddenAntigravityTranscriptTurns(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  providerSessionId: string,
  keptStepRevisions: AntigravityJournalView['keptStepRevisions']
): readonly AntigravityTranscriptTurn[] {
  if (!transcriptTurns.some((turn) => turn.user?.hidden)) {
    return transcriptTurns
  }
  const aligned: AntigravityTranscriptTurn[] = []
  let journalIndex = 0
  let matchingPrefix = true

  const advanceIfMatched = (candidate: AntigravityTranscriptTurn): void => {
    if (!matchingPrefix) {
      return
    }
    const journalTurn = journalTurns[journalIndex]
    if (journalTurn && antigravityUserPromptsMatch(journalTurn, candidate)) {
      journalIndex++
    } else {
      matchingPrefix = false
    }
  }

  for (const turn of transcriptTurns) {
    if (!turn.user?.hidden) {
      aligned.push(turn)
      advanceIfMatched(turn)
      continue
    }
    const journalTurn = matchingPrefix ? journalTurns[journalIndex] : undefined
    if (
      journalTurn &&
      journalTurn.userItemId !== null &&
      antigravityUserPromptsMatch(journalTurn, turn)
    ) {
      aligned.push(turn)
      journalIndex++
      continue
    }
    if (turn.assistants.length === 0) {
      continue
    }
    let keptCount = 0
    const prevTurn = matchingPrefix && journalIndex > 0 ? journalTurns[journalIndex - 1] : undefined
    if (aligned.length > 0 && prevTurn) {
      const nextTurn = journalTurns[journalIndex]
      while (keptCount < turn.assistants.length) {
        const kept = keptStepRevisions.get(
          agentJournalItemKey(
            legacyAntigravityStepIdentity(providerSessionId, turn.assistants[keptCount]!.recordId)
          )
        )
        if (
          !kept ||
          compareAgentJournalItems(kept.position, prevTurn.endPosition) > 0 ||
          (nextTurn !== undefined &&
            compareAgentJournalItems(kept.position, nextTurn.startPosition) >= 0)
        ) {
          break
        }
        keptCount++
      }
      if (keptCount > 0) {
        const previous = aligned.at(-1)!
        aligned[aligned.length - 1] = buildTurnFromAssistants(previous.user, [
          ...previous.assistants,
          ...turn.assistants.slice(0, keptCount)
        ])
      }
      if (keptCount === turn.assistants.length) {
        continue
      }
    }
    const assistantOnly = buildTurnFromAssistants(null, turn.assistants.slice(keptCount))
    aligned.push(assistantOnly)
    advanceIfMatched(assistantOnly)
  }

  return aligned
}

/** Finds matched imported-only steps whose cleaned body differs from the journal revision on disk. */
export function collectMatchedImportedStepRevisions(input: {
  providerSessionId: string
  journalTurns: readonly AntigravityJournalTurn[]
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  matchedPrefix: number
  keptStepRevisions: ReadonlyMap<string, { revision: number; bodyDigest: string }>
  tombstonedKeys?: ReadonlySet<string>
}): MatchedImportedStepRevision[] {
  if (input.keptStepRevisions.size === 0 || input.matchedPrefix === 0) {
    return []
  }
  const revisions: MatchedImportedStepRevision[] = []
  for (let index = 0; index < input.matchedPrefix; index++) {
    if (!input.journalTurns[index]?.importedOnly) {
      continue
    }
    const turn = input.transcriptTurns[index]!
    const steps = turn.user && !turn.user.hidden ? [turn.user, ...turn.assistants] : turn.assistants
    for (const step of steps) {
      const identity = legacyAntigravityStepIdentity(input.providerSessionId, step.recordId)
      const key = agentJournalItemKey(identity)
      if (input.tombstonedKeys?.has(key)) {
        continue
      }
      const kept = input.keptStepRevisions.get(key)
      if (kept && kept.bodyDigest !== step.bodyDigest) {
        revisions.push({ step, identity, key, revision: kept.revision })
      }
    }
  }
  return revisions
}

/** Resolves hidden-turn alignment, steers, matched prefix, and pending matched-prefix revisions. */
export function matchAntigravityReconcileTurns(input: {
  providerSessionId: string
  baseline: Pick<AntigravityJournalView, 'journalTurns' | 'keptStepRevisions'>
  rawTranscriptTurns: readonly AntigravityTranscriptTurn[]
}): {
  journalTurns: readonly AntigravityJournalTurn[]
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  matchedPrefix: number
  hasMatchedRevisions: boolean
} {
  const resolveTranscriptTurns = (turns: readonly AntigravityJournalTurn[]) =>
    alignHiddenAntigravityTranscriptTurns(
      turns,
      input.rawTranscriptTurns,
      input.providerSessionId,
      input.baseline.keptStepRevisions
    )
  const journalTurns = withoutUnrecordedAntigravitySteers(
    input.baseline.journalTurns,
    input.rawTranscriptTurns,
    resolveTranscriptTurns
  )
  const transcriptTurns = resolveTranscriptTurns(journalTurns)
  const matchedPrefix = findAntigravityReconcileMatchedPrefix(journalTurns, transcriptTurns)
  const hasMatchedRevisions =
    collectMatchedImportedStepRevisions({
      providerSessionId: input.providerSessionId,
      journalTurns,
      transcriptTurns,
      matchedPrefix,
      keptStepRevisions: input.baseline.keptStepRevisions
    }).length > 0
  return { journalTurns, transcriptTurns, matchedPrefix, hasMatchedRevisions }
}

/** Builds in-place revision batches for matched imported-only steps without inserting dividers. */
export async function planMatchedImportedStepRevisions(input: {
  providerSessionId: string
  baseline: AntigravityJournalView
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  matchedPrefix: number
  tombstonedKeys: ReadonlySet<string>
  check: () => void
}): Promise<HistoryCatchUpPlan[]> {
  const matchedRevisions = collectMatchedImportedStepRevisions({
    providerSessionId: input.providerSessionId,
    journalTurns: input.baseline.journalTurns,
    transcriptTurns: input.transcriptTurns,
    matchedPrefix: input.matchedPrefix,
    keptStepRevisions: input.baseline.keptStepRevisions,
    tombstonedKeys: input.tombstonedKeys
  })
  if (matchedRevisions.length === 0) {
    return []
  }
  const reviseBatches = createHistoryCatchUpBatches(() => {})
  for (const { step, key, revision } of matchedRevisions) {
    input.check()
    const { mutation } = antigravityImportedStepMutation(input.providerSessionId, step)
    reviseBatches.revise(mutation, { canonicalItemId: key, revision })
    await reviseBatches.pause()
  }
  return reviseBatches.size > 0
    ? reviseBatches.finish('antigravity-transcript-normalize', [
        input.baseline.physicalCursor.epoch,
        input.baseline.physicalCursor.sequence,
        input.providerSessionId,
        input.matchedPrefix
      ])
    : []
}
