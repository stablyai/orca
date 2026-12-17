import {
  finalizePartialOptionalAlignment,
  findFirstUnanchoredDirtyFailure,
  findUnconfirmedUnskippedRewind,
  isOptionalAntigravityTurn,
  type OmittedAntigravityTurn,
  type OptionalAlignmentResult
} from './antigravity-transcript-optional-alignment-guards'
import {
  antigravityAssistantsMatch,
  antigravityRewindIsConfirmed,
  antigravityUserPromptsMatch,
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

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
      keptPos,
      exactDigestCache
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
    const unanchoredDirty = findFirstUnanchoredDirtyFailure(
      unskipped,
      transcriptTurns,
      unskippedPrefix
    )
    const effectivePrefix = unanchoredDirty === -1 ? unskippedPrefix : unanchoredDirty
    if (effectivePrefix === unskipped.length) {
      return (
        findUnconfirmedUnskippedRewind(
          journalTurns,
          transcriptTurns,
          unskipped,
          unskippedKeptIndices,
          omittedBeforeEntry,
          effectivePrefix,
          exactDigestCache
        ) ?? { kind: 'matched', journalTurns: unskipped, matchedPrefix: effectivePrefix }
      )
    }
    if (
      !antigravityRewindIsConfirmed(unskipped, transcriptTurns, effectivePrefix, exactDigestCache)
    ) {
      return { kind: 'partial', journalTurns: unskipped, matchedPrefix: effectivePrefix }
    }
    return finalizePartialOptionalAlignment(
      journalTurns,
      transcriptTurns,
      unskipped,
      unskippedKeptIndices,
      omittedBeforeEntry,
      effectivePrefix,
      exactDigestCache
    )
  }
  return null
}
