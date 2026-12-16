import {
  antigravityUserPromptsMatch,
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

const MAX_OPTIONAL_ALIGNMENT_CELLS = 65_536

function isOptionalAntigravityTurn(turn: AntigravityJournalTurn): boolean {
  return turn.unansweredSteer || turn.unrecordedFailure === true
}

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
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number } {
  let matchedPrefix = findAntigravityReconcileMatchedPrefix(journalTurns, transcriptTurns)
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
        Math.min(sameThrough, matchedPrefix)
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

type OptionalAlignmentResult =
  | {
      kind: 'matched'
      journalTurns: readonly AntigravityJournalTurn[]
      matchedPrefix: number
    }
  | { kind: 'no-match' }
  | { kind: 'budget-exceeded' }

export type AntigravityTranscriptMatch = {
  journalTurns: readonly AntigravityJournalTurn[]
  matchedPrefix: number
  alignmentBudgetExceeded?: true
}

function alignPreservingRequiredTurns(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): OptionalAlignmentResult {
  const firstOptional = journalTurns.findIndex(isOptionalAntigravityTurn)
  if (firstOptional === -1) {
    return { kind: 'no-match' }
  }
  const total = journalTurns.length
  const recorded = transcriptTurns.length
  let optionalCount = 0
  for (let i = firstOptional; i < total; i++) {
    if (isOptionalAntigravityTurn(journalTurns[i]!)) {
      optionalCount++
    }
  }
  if (total - optionalCount > recorded) {
    return { kind: 'no-match' }
  }
  for (let i = 0; i < firstOptional; i++) {
    if (!antigravityUserPromptsMatch(journalTurns[i]!, transcriptTurns[i]!)) {
      return { kind: 'no-match' }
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
  let remainingOptional = optionalCount
  const minFinalSkip = Math.max(0, total - recorded)

  for (let row = 0; row < rows; row++) {
    const i = firstOptional + row
    const turn = journalTurns[i]!
    const optional = isOptionalAntigravityTurn(turn)
    if (optional) {
      remainingOptional--
    }
    next.fill(0)
    let nextMaxSkip = -1
    const minReachableS = Math.max(0, minFinalSkip - remainingOptional - (optional ? 1 : 0))
    for (let s = minReachableS; s <= maxPrevSkip; s++) {
      if (prev[s] === 0) {
        continue
      }
      const k = i - s
      if (k < recorded && antigravityUserPromptsMatch(turn, transcriptTurns[k]!) && next[s] === 0) {
        next[s] = 1
        choice[row * width + s] = 1
        if (s > nextMaxSkip) {
          nextMaxSkip = s
        }
      }
      if (optional && s + 1 < width && next[s + 1] === 0) {
        next[s + 1] = 1
        choice[row * width + s + 1] = 2
        if (s + 1 > nextMaxSkip) {
          nextMaxSkip = s + 1
        }
      }
    }
    if (nextMaxSkip === -1) {
      return { kind: 'no-match' }
    }
    const tmp = prev
    prev = next
    next = tmp
    maxPrevSkip = nextMaxSkip
  }

  for (let s = minFinalSkip; s <= maxPrevSkip; s++) {
    if (prev[s] === 0) {
      continue
    }
    const suffix: AntigravityJournalTurn[] = []
    let curS = s
    for (let row = rows - 1; row >= 0; row--) {
      const action = choice[row * width + curS]!
      if (action === 1) {
        suffix.push(journalTurns[firstOptional + row]!)
      } else {
        curS--
      }
    }
    suffix.reverse()
    const kept = [...journalTurns.slice(0, firstOptional), ...suffix]
    if (findAntigravityReconcileMatchedPrefix(kept, transcriptTurns, kept.length) === kept.length) {
      return { kind: 'matched', journalTurns: kept, matchedPrefix: kept.length }
    }
  }
  return { kind: 'no-match' }
}

function alignSuffixPastRawPrefix(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): AntigravityTranscriptMatch | null {
  const rawPrefix = findAntigravityReconcileMatchedPrefix(journalTurns, transcriptTurns)
  if (rawPrefix === 0) {
    return null
  }
  const tail = alignPreservingRequiredTurns(
    journalTurns.slice(rawPrefix),
    transcriptTurns.slice(rawPrefix)
  )
  if (tail.kind !== 'matched') {
    return null
  }
  const kept = [...journalTurns.slice(0, rawPrefix), ...tail.journalTurns]
  return kept.length === transcriptTurns.length &&
    findAntigravityReconcileMatchedPrefix(kept, transcriptTurns, kept.length) === kept.length
    ? { journalTurns: kept, matchedPrefix: kept.length }
    : null
}

function trimTrailingUnrecordedFailures(
  base: { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number },
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): AntigravityTranscriptMatch | null {
  if (
    base.matchedPrefix !== transcriptTurns.length ||
    !base.journalTurns.slice(base.matchedPrefix).every((turn) => turn.unrecordedFailure === true)
  ) {
    return null
  }
  const trimmed = base.journalTurns.slice(0, base.matchedPrefix)
  const trimmedPrefix = findAntigravityReconcileMatchedPrefix(
    trimmed,
    transcriptTurns,
    base.matchedPrefix
  )
  return trimmedPrefix === trimmed.length
    ? { journalTurns: trimmed, matchedPrefix: trimmedPrefix }
    : null
}

/** Omit unrecorded steers or output-less failed turns when doing so avoids false rewinds. */
export function matchAntigravityTranscript(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): AntigravityTranscriptMatch {
  const base = matchAntigravitySteers(journalTurns, transcriptTurns)
  if (
    base.matchedPrefix === base.journalTurns.length ||
    !journalTurns.some((turn) => turn.unrecordedFailure === true)
  ) {
    return base
  }
  const aligned = alignPreservingRequiredTurns(journalTurns, transcriptTurns)
  if (aligned.kind === 'matched') {
    return { journalTurns: aligned.journalTurns, matchedPrefix: aligned.matchedPrefix }
  }
  if (aligned.kind === 'no-match') {
    return base
  }
  return (
    alignSuffixPastRawPrefix(journalTurns, transcriptTurns) ??
    trimTrailingUnrecordedFailures(base, transcriptTurns) ?? {
      ...base,
      alignmentBudgetExceeded: true
    }
  )
}
