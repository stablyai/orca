import {
  antigravityAssistantsExplicitlyDiffer,
  antigravityAssistantsMatch,
  antigravityRewindIsConfirmed,
  antigravityRewindTurnMatches,
  antigravityUserPromptsMatch,
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

export type OmittedAntigravityTurn = { index: number; turn: AntigravityJournalTurn }

export type OptionalAlignmentResult =
  | {
      kind: 'matched'
      journalTurns: readonly AntigravityJournalTurn[]
      matchedPrefix: number
    }
  | {
      kind: 'partial'
      journalTurns: readonly AntigravityJournalTurn[]
      matchedPrefix: number
      preservedTurnItemIds?: ReadonlySet<string>
    }
  | { kind: 'no-match' }
  | { kind: 'budget-exceeded' }

export function isOptionalAntigravityTurn(turn: AntigravityJournalTurn): boolean {
  return turn.unansweredSteer || turn.unrecordedFailure === true
}

export function consumesRepliedTurnWithFailure(
  turns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  prefix: number
): boolean {
  for (let i = 0; i < prefix; i++) {
    if (turns[i]!.unrecordedFailure === true && transcriptTurns[i]?.hasAssistText === true) {
      return true
    }
  }
  return false
}

export function collectPreservedTurnItemIds(
  turns: readonly AntigravityJournalTurn[]
): ReadonlySet<string> | undefined {
  const ids = new Set(turns.flatMap((turn) => [...turn.turnItemIds]))
  return ids.size > 0 ? ids : undefined
}

export function findUnconfirmedUnskippedRewind(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  keptTurns: readonly AntigravityJournalTurn[],
  keptIndices: readonly number[],
  omitted: readonly OmittedAntigravityTurn[],
  matchedPrefix: number
): OptionalAlignmentResult | null {
  if (matchedPrefix >= transcriptTurns.length || omitted.length === 0) {
    return null
  }
  const alignedIndexByOrigIndex = new Map<number, number>()
  for (let i = 0; i < Math.min(matchedPrefix, keptIndices.length); i++) {
    alignedIndexByOrigIndex.set(keptIndices[i]!, i)
  }
  let keptPos = 0
  for (const entry of omitted) {
    while (keptPos < keptIndices.length && keptIndices[keptPos]! < entry.index) {
      keptPos++
    }
    if (keptPos >= keptIndices.length) {
      break
    }
    const unskipped = [...keptTurns.slice(0, keptPos), ...journalTurns.slice(entry.index)]
    const unskippedPrefix = findAntigravityReconcileMatchedPrefix(
      unskipped,
      transcriptTurns,
      keptPos
    )
    const guardPrefix = Math.min(unskippedPrefix, keptPos)
    const scanStart = Math.max(guardPrefix + 1, matchedPrefix)
    if (!unskipped.slice(scanStart - 1).some((turn) => !turn.importedOnly)) {
      continue
    }
    const commonLength = Math.min(unskipped.length, transcriptTurns.length)
    for (let index = scanStart; index < commonLength; index++) {
      const journalTurn = unskipped[index]!
      const transcriptTurn = transcriptTurns[index]!
      if (
        (journalTurn.unrecordedFailure === true && transcriptTurn.hasAssistText) ||
        !antigravityRewindTurnMatches(journalTurn, transcriptTurn)
      ) {
        continue
      }
      const origIndex = entry.index + (index - keptPos)
      const alignedIndex = alignedIndexByOrigIndex.get(origIndex)
      const disambiguatedKeptTurn =
        alignedIndex !== undefined &&
        !journalTurn.importedOnly &&
        antigravityAssistantsExplicitlyDiffer(journalTurn, transcriptTurn) &&
        antigravityAssistantsMatch(journalTurn, transcriptTurns[alignedIndex]!)
      if (!disambiguatedKeptTurn) {
        // Do not skip an optional turn when keeping it preserves a later aligned native turn.
        return { kind: 'partial', journalTurns: unskipped, matchedPrefix: guardPrefix }
      }
    }
  }
  return null
}

export function finalizePartialOptionalAlignment(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  rawCandidate: readonly AntigravityJournalTurn[],
  keptIndices: readonly number[],
  omitted: readonly OmittedAntigravityTurn[],
  rawMatchedPrefix: number
): OptionalAlignmentResult {
  let maxOptionalSkip = 0
  while (
    rawMatchedPrefix + maxOptionalSkip < rawCandidate.length &&
    isOptionalAntigravityTurn(rawCandidate[rawMatchedPrefix + maxOptionalSkip]!)
  ) {
    maxOptionalSkip++
  }
  const tailStart = rawMatchedPrefix + maxOptionalSkip
  const keptOmitted =
    tailStart < keptIndices.length
      ? omitted.filter((entry) => entry.index < keptIndices[tailStart]!)
      : omitted
  const unconfirmed = findUnconfirmedUnskippedRewind(
    journalTurns,
    transcriptTurns,
    rawCandidate,
    keptIndices,
    keptOmitted,
    rawMatchedPrefix
  )
  if (unconfirmed) {
    return unconfirmed
  }
  const preservedTurns = keptOmitted.map((entry) => entry.turn)
  let kept: readonly AntigravityJournalTurn[] = rawCandidate
  if (maxOptionalSkip > 0) {
    const fullSkipped = [
      ...rawCandidate.slice(0, rawMatchedPrefix),
      ...rawCandidate.slice(tailStart)
    ]
    if (!antigravityRewindIsConfirmed(fullSkipped, transcriptTurns, rawMatchedPrefix)) {
      return { kind: 'partial', journalTurns: fullSkipped, matchedPrefix: rawMatchedPrefix }
    }
    if (rawCandidate.slice(tailStart).some((turn) => !turn.importedOnly)) {
      for (let count = 0; count < maxOptionalSkip; count++) {
        const candidateKept =
          count === 0
            ? rawCandidate
            : [
                ...rawCandidate.slice(0, rawMatchedPrefix),
                ...rawCandidate.slice(rawMatchedPrefix + count)
              ]
        const shiftedTailStart = rawMatchedPrefix + (maxOptionalSkip - count)
        const commonLength = Math.min(candidateKept.length, transcriptTurns.length)
        for (let index = shiftedTailStart; index < commonLength; index++) {
          const turn = candidateKept[index]!
          const transcriptTurn = transcriptTurns[index]!
          if (
            !(turn.unrecordedFailure === true && transcriptTurn.hasAssistText) &&
            antigravityRewindTurnMatches(turn, transcriptTurn)
          ) {
            return {
              kind: 'partial',
              journalTurns: candidateKept,
              matchedPrefix: rawMatchedPrefix
            }
          }
        }
      }
    }
    preservedTurns.push(...rawCandidate.slice(rawMatchedPrefix, tailStart))
    kept = fullSkipped
  }
  const preservedTurnItemIds = collectPreservedTurnItemIds(preservedTurns)
  return {
    kind: 'partial',
    journalTurns: kept,
    matchedPrefix: rawMatchedPrefix,
    ...(preservedTurnItemIds ? { preservedTurnItemIds } : {})
  }
}

export function findReplyMatchedUnskippedFailure(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  keptTurns: readonly AntigravityJournalTurn[],
  keptIndices: readonly number[],
  omitted: readonly OmittedAntigravityTurn[],
  matchedPrefix: number,
  exactDigestCache?: Map<string, string>
): OptionalAlignmentResult | null {
  if (omitted.length === 0) {
    return null
  }
  let lastReplyDiscrepancy = -1
  for (let idx = 0; idx < matchedPrefix; idx++) {
    if (keptTurns[idx]!.hasAssistText && !transcriptTurns[idx]!.hasAssistText) {
      lastReplyDiscrepancy = idx
    }
  }
  if (lastReplyDiscrepancy === -1) {
    return null
  }
  let keptPos = 0
  for (let omittedIndex = 0; omittedIndex < omitted.length; omittedIndex++) {
    const entry = omitted[omittedIndex]!
    while (keptPos < keptIndices.length && keptIndices[keptPos]! < entry.index) {
      keptPos++
    }
    if (keptPos > lastReplyDiscrepancy || keptPos >= keptIndices.length) {
      break
    }
    const unskipped = [...keptTurns.slice(0, keptPos), ...journalTurns.slice(entry.index)]
    let discrepancyIdx = -1
    const alignedEnd = Math.min(matchedPrefix, unskipped.length)
    for (let idx = keptPos; idx < alignedEnd; idx++) {
      if (!antigravityUserPromptsMatch(unskipped[idx]!, transcriptTurns[idx]!, exactDigestCache)) {
        break
      }
      if (unskipped[idx]!.unrecordedFailure === true && transcriptTurns[idx]!.hasAssistText) {
        break
      }
      if (
        keptTurns[idx]!.hasAssistText &&
        !transcriptTurns[idx]!.hasAssistText &&
        !unskipped[idx]!.hasAssistText
      ) {
        discrepancyIdx = idx
        break
      }
    }
    if (discrepancyIdx === -1) {
      continue
    }
    const unskippedPrefix = findAntigravityReconcileMatchedPrefix(
      unskipped,
      transcriptTurns,
      keptPos
    )
    let hasAnchoredLaterRequiredTurn = false
    for (let after = discrepancyIdx + 1; after < matchedPrefix; after++) {
      const turn = keptTurns[after]!
      const unskippedOrigIndex = keptPos + (keptIndices[after]! - entry.index)
      if (
        unskippedOrigIndex >= unskippedPrefix &&
        !turn.importedOnly &&
        !isOptionalAntigravityTurn(turn) &&
        antigravityAssistantsMatch(turn, transcriptTurns[after]!)
      ) {
        hasAnchoredLaterRequiredTurn = true
        break
      }
    }
    if (hasAnchoredLaterRequiredTurn) {
      continue
    }
    const unskippedKeptIndices = [
      ...keptIndices.slice(0, keptPos),
      ...Array.from({ length: unskipped.length - keptPos }, (_, offset) => entry.index + offset)
    ]
    const omittedBeforeEntry = omitted.slice(0, omittedIndex)
    if (unskippedPrefix === unskipped.length) {
      return (
        findUnconfirmedUnskippedRewind(
          journalTurns,
          transcriptTurns,
          unskipped,
          unskippedKeptIndices,
          omittedBeforeEntry,
          unskippedPrefix
        ) ?? { kind: 'matched', journalTurns: unskipped, matchedPrefix: unskippedPrefix }
      )
    }
    if (!antigravityRewindIsConfirmed(unskipped, transcriptTurns, unskippedPrefix)) {
      return { kind: 'partial', journalTurns: unskipped, matchedPrefix: unskippedPrefix }
    }
    return finalizePartialOptionalAlignment(
      journalTurns,
      transcriptTurns,
      unskipped,
      unskippedKeptIndices,
      omittedBeforeEntry,
      unskippedPrefix
    )
  }
  return null
}
