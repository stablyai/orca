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

const MAX_OPTIONAL_ALIGNMENT_CELLS = 65_536

export function isOptionalAntigravityTurn(turn: AntigravityJournalTurn): boolean {
  return turn.unansweredSteer || turn.unrecordedFailure === true
}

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

export function collectPreservedTurnItemIds(
  turns: readonly AntigravityJournalTurn[]
): ReadonlySet<string> | undefined {
  const ids = new Set(turns.flatMap((turn) => [...turn.turnItemIds]))
  return ids.size > 0 ? ids : undefined
}

function findUnconfirmedUnskippedRewind(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  keptTurns: readonly AntigravityJournalTurn[],
  keptIndices: readonly number[],
  omitted: readonly { index: number; turn: AntigravityJournalTurn }[],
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
    if (unskippedPrefix >= unskipped.length) {
      continue
    }
    const checkStart = Math.max(unskippedPrefix, matchedPrefix - 1)
    if (!unskipped.slice(checkStart).some((turn) => !turn.importedOnly)) {
      continue
    }
    const commonLength = Math.min(unskipped.length, transcriptTurns.length)
    for (let index = checkStart + 1; index < commonLength; index++) {
      const journalTurn = unskipped[index]!
      const transcriptTurn = transcriptTurns[index]!
      if (!antigravityRewindTurnMatches(journalTurn, transcriptTurn)) {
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
        return { kind: 'partial', journalTurns: unskipped, matchedPrefix: unskippedPrefix }
      }
    }
  }
  return null
}

export function alignPreservingRequiredTurns(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): OptionalAlignmentResult {
  const firstOptional = journalTurns.findIndex(isOptionalAntigravityTurn)
  const recorded = transcriptTurns.length
  if (firstOptional === -1 || firstOptional > recorded) {
    return { kind: 'no-match' }
  }
  for (let i = 0; i < firstOptional; i++) {
    if (!antigravityUserPromptsMatch(journalTurns[i]!, transcriptTurns[i]!)) {
      return { kind: 'no-match' }
    }
  }
  const optionalCount = journalTurns.slice(firstOptional).filter(isOptionalAntigravityTurn).length
  const rows = journalTurns.length - firstOptional
  const width = optionalCount + 1
  if (rows * width > MAX_OPTIONAL_ALIGNMENT_CELLS) {
    return { kind: 'budget-exceeded' }
  }
  const choice = new Uint8Array(rows * width)
  let prev = new Uint8Array(width)
  let next = new Uint8Array(width)
  prev[0] = 1
  let maxPrevSkip = 0
  let completedRows = 0
  let bestMatchedK = firstOptional

  for (let row = 0; row < rows; row++) {
    const i = firstOptional + row
    const turn = journalTurns[i]!
    const optional = isOptionalAntigravityTurn(turn)
    next.fill(0)
    let nextMaxSkip = -1
    for (let s = 0; s <= maxPrevSkip; s++) {
      if (prev[s] === 0) {
        continue
      }
      const k = i - s
      if (k < recorded && antigravityUserPromptsMatch(turn, transcriptTurns[k]!) && next[s] === 0) {
        next[s] = 1
        choice[row * width + s] = 1
        nextMaxSkip = Math.max(nextMaxSkip, s)
        bestMatchedK = Math.max(bestMatchedK, k + 1)
      }
      if (optional && s + 1 < width && next[s + 1] === 0) {
        next[s + 1] = 1
        choice[row * width + s + 1] = 2
        nextMaxSkip = Math.max(nextMaxSkip, s + 1)
      }
    }
    if (nextMaxSkip === -1) {
      break
    }
    completedRows = row + 1
    ;[prev, next] = [next, prev]
    maxPrevSkip = nextMaxSkip
  }

  const reconstructPrefix = (endRow: number, finalS: number) => {
    const keptPrefix = journalTurns.slice(0, firstOptional)
    const keptIndices = Array.from({ length: firstOptional }, (_, i) => i)
    const omitted: { index: number; turn: AntigravityJournalTurn }[] = []
    if (endRow === -1) {
      return { keptPrefix, keptIndices, omitted }
    }
    const suffix: AntigravityJournalTurn[] = []
    const suffixIndices: number[] = []
    let curS = finalS
    for (let row = endRow; row >= 0; row--) {
      const index = firstOptional + row
      const turn = journalTurns[index]!
      if (choice[row * width + curS] === 1) {
        suffix.push(turn)
        suffixIndices.push(index)
      } else {
        omitted.push({ index, turn })
        curS--
      }
    }
    suffix.reverse()
    suffixIndices.reverse()
    omitted.reverse()
    keptPrefix.push(...suffix)
    keptIndices.push(...suffixIndices)
    return { keptPrefix, keptIndices, omitted }
  }

  if (completedRows === rows) {
    for (let s = 0; s <= maxPrevSkip; s++) {
      if (prev[s] === 0) {
        continue
      }
      const { keptPrefix, keptIndices, omitted } = reconstructPrefix(rows - 1, s)
      if (
        findAntigravityReconcileMatchedPrefix(keptPrefix, transcriptTurns, keptPrefix.length) ===
        keptPrefix.length
      ) {
        return (
          findUnconfirmedUnskippedRewind(
            journalTurns,
            transcriptTurns,
            keptPrefix,
            keptIndices,
            omitted,
            keptPrefix.length
          ) ?? { kind: 'matched', journalTurns: keptPrefix, matchedPrefix: keptPrefix.length }
        )
      }
    }
  }

  const endpoints: { endRow: number; s: number }[] = []
  if (bestMatchedK === firstOptional) {
    endpoints.push({ endRow: -1, s: 0 })
  } else {
    for (let row = 0; row < completedRows; row++) {
      const s = firstOptional + row + 1 - bestMatchedK
      if (s >= 0 && s < width && choice[row * width + s] === 1) {
        endpoints.push({ endRow: row, s })
      }
    }
  }

  let bestConfirmed:
    | {
        endRow: number
        rawCandidate: AntigravityJournalTurn[]
        rawMatchedPrefix: number
        keptIndices: number[]
        omitted: { index: number; turn: AntigravityJournalTurn }[]
      }
    | undefined

  for (const { endRow, s } of endpoints) {
    const { keptPrefix, keptIndices, omitted } = reconstructPrefix(endRow, s)
    const suffixStart = firstOptional + endRow + 1
    const rawCandidate = [...keptPrefix, ...journalTurns.slice(suffixStart)]
    const rawMatchedPrefix = findAntigravityReconcileMatchedPrefix(
      rawCandidate,
      transcriptTurns,
      bestMatchedK
    )
    if (!antigravityRewindIsConfirmed(rawCandidate, transcriptTurns, rawMatchedPrefix)) {
      // Preserve raw candidate so downstream rewind confirmation keeps protecting later aligned turns.
      return { kind: 'partial', journalTurns: rawCandidate, matchedPrefix: rawMatchedPrefix }
    }
    if (
      !bestConfirmed ||
      rawMatchedPrefix > bestConfirmed.rawMatchedPrefix ||
      (rawMatchedPrefix === bestConfirmed.rawMatchedPrefix && endRow > bestConfirmed.endRow)
    ) {
      bestConfirmed = { endRow, rawCandidate, rawMatchedPrefix, keptIndices, omitted }
    }
  }

  if (!bestConfirmed) {
    return { kind: 'no-match' }
  }

  const { rawCandidate, rawMatchedPrefix, keptIndices, omitted } = bestConfirmed
  const keptOmitted =
    rawMatchedPrefix < keptIndices.length
      ? omitted.filter((entry) => entry.index < keptIndices[rawMatchedPrefix]!)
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
  const transcriptTail = transcriptTurns.slice(rawMatchedPrefix)
  let skipCount = 0
  while (
    rawMatchedPrefix + skipCount < rawCandidate.length &&
    isOptionalAntigravityTurn(rawCandidate[rawMatchedPrefix + skipCount]!)
  ) {
    if (
      transcriptTail.length > 0 &&
      !antigravityRewindIsConfirmed(
        rawCandidate.slice(rawMatchedPrefix + skipCount),
        transcriptTail,
        0
      )
    ) {
      break
    }
    preservedTurns.push(rawCandidate[rawMatchedPrefix + skipCount]!)
    skipCount++
  }
  const kept =
    skipCount === 0
      ? rawCandidate
      : [
          ...rawCandidate.slice(0, rawMatchedPrefix),
          ...rawCandidate.slice(rawMatchedPrefix + skipCount)
        ]
  const preservedTurnItemIds = collectPreservedTurnItemIds(preservedTurns)
  return {
    kind: 'partial',
    journalTurns: kept,
    matchedPrefix: rawMatchedPrefix,
    ...(preservedTurnItemIds ? { preservedTurnItemIds } : {})
  }
}
