import {
  antigravityAssistantsExplicitlyDiffer,
  antigravityAssistantsMatch,
  antigravityRewindIsConfirmed,
  antigravityRewindTurnMatches,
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

export function findFirstUnanchoredDirtyFailure(
  turns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  prefix: number
): number {
  let lastAnchor = -1
  for (let i = prefix - 1; i >= 0; i--) {
    const turn = turns[i]!
    const transcriptTurn = transcriptTurns[i]
    if (
      transcriptTurn &&
      !turn.importedOnly &&
      !isOptionalAntigravityTurn(turn) &&
      turn.hasAssistText &&
      turn.assistTextDigest !== null &&
      antigravityAssistantsMatch(turn, transcriptTurn)
    ) {
      lastAnchor = i
      break
    }
  }
  for (let i = lastAnchor + 1; i < prefix; i++) {
    if (turns[i]!.unrecordedFailure === true && transcriptTurns[i]?.hasAssistText === true) {
      return i
    }
  }
  return -1
}

export function collectPreservedTurnItemIds(
  turns: readonly AntigravityJournalTurn[]
): ReadonlySet<string> | undefined {
  const ids = new Set(turns.flatMap((turn) => [...turn.turnItemIds]))
  return ids.size > 0 ? ids : undefined
}

export function reconstructOptionalAlignmentPrefix(
  journalTurns: readonly AntigravityJournalTurn[],
  firstOptional: number,
  width: number,
  endRow: number,
  finalS: number,
  table: Uint8Array
): {
  keptPrefix: AntigravityJournalTurn[]
  keptIndices: number[]
  omitted: OmittedAntigravityTurn[]
} {
  const keptPrefix = journalTurns.slice(0, firstOptional)
  const keptIndices = Array.from({ length: firstOptional }, (_, i) => i)
  const suffix: AntigravityJournalTurn[] = []
  const suffixIndices: number[] = []
  const omitted: OmittedAntigravityTurn[] = []
  let curS = finalS
  for (let row = endRow; row >= 0; row--) {
    const index = firstOptional + row
    const turn = journalTurns[index]!
    if (table[row * width + curS] === 1) {
      suffix.push(turn)
      suffixIndices.push(index)
    } else {
      omitted.push({ index, turn })
      curS--
    }
  }
  return {
    keptPrefix: [...keptPrefix, ...suffix.toReversed()],
    keptIndices: [...keptIndices, ...suffixIndices.toReversed()],
    omitted: omitted.toReversed()
  }
}

export function collectOptionalAlignmentEndpoints(
  targetK: number,
  firstOptional: number,
  width: number,
  table: Uint8Array,
  limitRows: number
): { endRow: number; s: number }[] {
  if (targetK === firstOptional) {
    return [{ endRow: -1, s: 0 }]
  }
  const list: { endRow: number; s: number }[] = []
  for (let row = 0; row < limitRows; row++) {
    const s = firstOptional + row + 1 - targetK
    if (s >= 0 && s < width && table[row * width + s] === 1) {
      list.push({ endRow: row, s })
    }
  }
  return list
}

export function findUnconfirmedUnskippedRewind(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  keptTurns: readonly AntigravityJournalTurn[],
  keptIndices: readonly number[],
  omitted: readonly OmittedAntigravityTurn[],
  matchedPrefix: number,
  exactDigestCache?: Map<string, string>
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
      keptPos,
      exactDigestCache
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
        !antigravityRewindTurnMatches(journalTurn, transcriptTurn, exactDigestCache)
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
  rawMatchedPrefix: number,
  exactDigestCache?: Map<string, string>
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
    rawMatchedPrefix,
    exactDigestCache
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
    if (
      !antigravityRewindIsConfirmed(
        fullSkipped,
        transcriptTurns,
        rawMatchedPrefix,
        exactDigestCache
      )
    ) {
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
            antigravityRewindTurnMatches(turn, transcriptTurn, exactDigestCache)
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
