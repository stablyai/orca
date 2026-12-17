import {
  antigravityRewindIsConfirmed,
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
  const ids = new Set<string>()
  for (const turn of turns) {
    for (const turnItemId of turn.turnItemIds) {
      ids.add(turnItemId)
    }
  }
  return ids.size > 0 ? ids : undefined
}

function reconstructOptionalPrefix(
  journalTurns: readonly AntigravityJournalTurn[],
  firstOptional: number,
  choice: Uint8Array,
  width: number,
  endRow: number,
  finalS: number
): {
  keptPrefix: AntigravityJournalTurn[]
  keptIndices: number[]
  omitted: { index: number; turn: AntigravityJournalTurn }[]
} {
  const keptPrefix = journalTurns.slice(0, firstOptional)
  const keptIndices = Array.from({ length: firstOptional }, (_, i) => i)
  if (endRow === -1) {
    return { keptPrefix, keptIndices, omitted: [] }
  }
  const suffix: AntigravityJournalTurn[] = []
  const suffixIndices: number[] = []
  const omitted: { index: number; turn: AntigravityJournalTurn }[] = []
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

export function alignPreservingRequiredTurns(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): OptionalAlignmentResult {
  const firstOptional = journalTurns.findIndex(isOptionalAntigravityTurn)
  if (firstOptional === -1) {
    return { kind: 'no-match' }
  }
  const total = journalTurns.length
  const recorded = transcriptTurns.length
  if (firstOptional > recorded) {
    return { kind: 'no-match' }
  }
  for (let i = 0; i < firstOptional; i++) {
    if (!antigravityUserPromptsMatch(journalTurns[i]!, transcriptTurns[i]!)) {
      return { kind: 'no-match' }
    }
  }
  let optionalCount = 0
  for (let i = firstOptional; i < total; i++) {
    if (isOptionalAntigravityTurn(journalTurns[i]!)) {
      optionalCount++
    }
  }
  const rows = total - firstOptional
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

  if (completedRows === rows) {
    for (let s = 0; s <= maxPrevSkip; s++) {
      if (prev[s] === 0) {
        continue
      }
      const { keptPrefix } = reconstructOptionalPrefix(
        journalTurns,
        firstOptional,
        choice,
        width,
        rows - 1,
        s
      )
      if (
        findAntigravityReconcileMatchedPrefix(keptPrefix, transcriptTurns, keptPrefix.length) ===
        keptPrefix.length
      ) {
        return { kind: 'matched', journalTurns: keptPrefix, matchedPrefix: keptPrefix.length }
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
    const { keptPrefix, keptIndices, omitted } = reconstructOptionalPrefix(
      journalTurns,
      firstOptional,
      choice,
      width,
      endRow,
      s
    )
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
  let firstDeletedOrigIndex =
    rawMatchedPrefix < keptIndices.length
      ? keptIndices[rawMatchedPrefix]!
      : firstOptional + bestConfirmed.endRow + 1
  while (
    firstDeletedOrigIndex < journalTurns.length &&
    isOptionalAntigravityTurn(journalTurns[firstDeletedOrigIndex]!)
  ) {
    firstDeletedOrigIndex++
  }
  const hasNativeRewoundTurn = journalTurns
    .slice(firstDeletedOrigIndex)
    .some((turn) => !turn.importedOnly)
  if (hasNativeRewoundTurn) {
    let keptPos = 0
    for (const entry of keptOmitted) {
      while (keptPos < keptIndices.length && keptIndices[keptPos]! < entry.index) {
        keptPos++
      }
      const firstDeletedInUnskipped = keptPos + (firstDeletedOrigIndex - entry.index)
      if (firstDeletedInUnskipped >= transcriptTurns.length) {
        continue
      }
      const unskipped = [...rawCandidate.slice(0, keptPos), ...journalTurns.slice(entry.index)]
      const unskippedPrefix = findAntigravityReconcileMatchedPrefix(
        unskipped,
        transcriptTurns,
        keptPos
      )
      const checkStart = Math.max(unskippedPrefix, firstDeletedInUnskipped - 1)
      if (
        unskippedPrefix < unskipped.length &&
        !antigravityRewindIsConfirmed(unskipped, transcriptTurns, checkStart)
      ) {
        // Do not skip an optional turn when keeping it preserves a later aligned rewound turn.
        return { kind: 'partial', journalTurns: unskipped, matchedPrefix: unskippedPrefix }
      }
    }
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
