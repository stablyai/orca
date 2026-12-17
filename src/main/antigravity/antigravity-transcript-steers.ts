import {
  alignPreservingRequiredTurns,
  collectPreservedTurnItemIds,
  isOptionalAntigravityTurn
} from './antigravity-transcript-optional-alignment'
import { consumesRepliedTurnWithFailure } from './antigravity-transcript-optional-alignment-guards'
import {
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

function samePrompt(a: AntigravityJournalTurn, b: AntigravityJournalTurn): boolean {
  return (
    a.userItemId !== null &&
    b.userItemId !== null &&
    a.userTextDigest === b.userTextDigest &&
    a.userTextLength === b.userTextLength &&
    a.userTextEmpty === b.userTextEmpty &&
    a.hasNonText === b.hasNonText &&
    a.agyRecordedPrompt?.digest === b.agyRecordedPrompt?.digest &&
    a.agyRecordedPrompt?.length === b.agyRecordedPrompt?.length
  )
}

function matchAntigravitySteers(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  exactDigestCache?: Map<string, string>
): { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number } {
  let matchedPrefix = findAntigravityReconcileMatchedPrefix(
    journalTurns,
    transcriptTurns,
    0,
    exactDigestCache
  )
  let kept: AntigravityJournalTurn[] | undefined
  let index = 0
  let sameThrough = 0
  for (const turn of journalTurns) {
    if (matchedPrefix === (kept ?? journalTurns).length) {
      break
    }
    if (turn.unansweredSteer) {
      kept ??= journalTurns.slice()
      // Only prompts from this index shift. Equal neighbors still match after the shift.
      sameThrough = Math.max(index, sameThrough)
      while (
        sameThrough < matchedPrefix &&
        samePrompt(kept[sameThrough]!, kept[sameThrough + 1]!)
      ) {
        sameThrough++
      }
      kept.splice(index, 1)
      const next = findAntigravityReconcileMatchedPrefix(
        kept,
        transcriptTurns,
        Math.min(sameThrough, matchedPrefix),
        exactDigestCache
      )
      // With one fewer turn, even the same prefix leaves fewer turns to rewind.
      if (next >= matchedPrefix) {
        matchedPrefix = next
        sameThrough--
        continue
      }
      kept.splice(index, 0, turn)
    }
    index++
  }
  return { journalTurns: kept ?? journalTurns, matchedPrefix }
}

export type AntigravityTranscriptMatch = {
  journalTurns: readonly AntigravityJournalTurn[]
  matchedPrefix: number
  preservedTurnItemIds?: ReadonlySet<string>
  alignmentBudgetExceeded?: true
}

function alignSuffixPastRawPrefix(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  exactDigestCache?: Map<string, string>
): AntigravityTranscriptMatch | null {
  const rawPrefix = findAntigravityReconcileMatchedPrefix(
    journalTurns,
    transcriptTurns,
    0,
    exactDigestCache
  )
  if (rawPrefix === 0 || consumesRepliedTurnWithFailure(journalTurns, transcriptTurns, rawPrefix)) {
    return null
  }
  const tail = alignPreservingRequiredTurns(
    journalTurns.slice(rawPrefix),
    transcriptTurns.slice(rawPrefix),
    exactDigestCache
  )
  if (tail.kind !== 'matched') {
    return null
  }
  const kept = [...journalTurns.slice(0, rawPrefix), ...tail.journalTurns]
  return kept.length === transcriptTurns.length &&
    !consumesRepliedTurnWithFailure(kept, transcriptTurns, kept.length) &&
    findAntigravityReconcileMatchedPrefix(kept, transcriptTurns, kept.length, exactDigestCache) ===
      kept.length
    ? { journalTurns: kept, matchedPrefix: kept.length }
    : null
}

function trimTrailingUnrecordedFailures(
  base: { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number },
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  exactDigestCache?: Map<string, string>
): AntigravityTranscriptMatch | null {
  if (
    base.matchedPrefix !== transcriptTurns.length ||
    consumesRepliedTurnWithFailure(base.journalTurns, transcriptTurns, base.matchedPrefix)
  ) {
    return null
  }
  if (
    base.journalTurns.slice(base.matchedPrefix).every((turn) => turn.unrecordedFailure === true)
  ) {
    const trimmed = base.journalTurns.slice(0, base.matchedPrefix)
    const trimmedPrefix = findAntigravityReconcileMatchedPrefix(
      trimmed,
      transcriptTurns,
      base.matchedPrefix,
      exactDigestCache
    )
    return trimmedPrefix === trimmed.length
      ? { journalTurns: trimmed, matchedPrefix: trimmedPrefix }
      : null
  }
  if (base.journalTurns.slice(0, base.matchedPrefix).some(isOptionalAntigravityTurn)) {
    return null
  }
  let skipEnd = base.matchedPrefix
  while (
    skipEnd < base.journalTurns.length &&
    isOptionalAntigravityTurn(base.journalTurns[skipEnd]!)
  ) {
    skipEnd++
  }
  if (skipEnd === base.matchedPrefix) {
    return null
  }
  const trimmed = [
    ...base.journalTurns.slice(0, base.matchedPrefix),
    ...base.journalTurns.slice(skipEnd)
  ]
  const trimmedPrefix = findAntigravityReconcileMatchedPrefix(
    trimmed,
    transcriptTurns,
    base.matchedPrefix,
    exactDigestCache
  )
  if (trimmedPrefix !== base.matchedPrefix) {
    return null
  }
  const preservedTurnItemIds = collectPreservedTurnItemIds(
    base.journalTurns.slice(base.matchedPrefix, skipEnd)
  )
  return {
    journalTurns: trimmed,
    matchedPrefix: trimmedPrefix,
    ...(preservedTurnItemIds ? { preservedTurnItemIds } : {})
  }
}

/** Omit unrecorded steers or output-less failed turns when doing so avoids false rewinds. */
export function matchAntigravityTranscript(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): AntigravityTranscriptMatch {
  const exactDigestCache = new Map<string, string>()
  const base = matchAntigravitySteers(journalTurns, transcriptTurns, exactDigestCache)
  const hasUnrecordedFailure = journalTurns.some((turn) => turn.unrecordedFailure === true)
  const consumesRepliedFailure =
    hasUnrecordedFailure &&
    consumesRepliedTurnWithFailure(base.journalTurns, transcriptTurns, base.matchedPrefix)
  if (
    !hasUnrecordedFailure ||
    (base.matchedPrefix === base.journalTurns.length && !consumesRepliedFailure)
  ) {
    return base
  }
  const aligned = alignPreservingRequiredTurns(journalTurns, transcriptTurns, exactDigestCache)
  if (aligned.kind === 'matched') {
    return { journalTurns: aligned.journalTurns, matchedPrefix: aligned.matchedPrefix }
  }
  if (aligned.kind === 'partial') {
    return {
      journalTurns: aligned.journalTurns,
      matchedPrefix: aligned.matchedPrefix,
      ...(aligned.preservedTurnItemIds
        ? { preservedTurnItemIds: aligned.preservedTurnItemIds }
        : {})
    }
  }
  if (aligned.kind === 'no-match') {
    return base
  }
  return (
    alignSuffixPastRawPrefix(journalTurns, transcriptTurns, exactDigestCache) ??
    trimTrailingUnrecordedFailures(base, transcriptTurns, exactDigestCache) ?? {
      ...base,
      alignmentBudgetExceeded: true
    }
  )
}
