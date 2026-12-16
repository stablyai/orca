import { antigravityExecutionMatches } from './antigravity-transcript-execution'
import {
  antigravityRewindIsConfirmed,
  antigravityShiftedTurnsMatch,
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

type TranscriptMatch = {
  journalTurns: readonly AntigravityJournalTurn[]
  matchedPrefix: number
  /** First new provider turn when omitted failures separate the two cursors. */
  importFrom?: number
  revisedImports?: ReadonlySet<number>
}

/** Omit an unanswered steer only if doing so shortens the tail that would be rewound. */
export function matchAntigravityTranscript(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  isFullTranscript = true
): TranscriptMatch {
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
  const turns = kept ?? journalTurns
  if (isFullTranscript && matchedPrefix > 0) {
    const aligned = alignRecordedRetries(turns, transcriptTurns, matchedPrefix)
    // An omitted steer could be the apparent external append.
    if (
      aligned &&
      ((aligned.importFrom ?? aligned.matchedPrefix) >= matchedPrefix ||
        turns.length === journalTurns.length) &&
      antigravityRewindIsConfirmed(turns, transcriptTurns, matchedPrefix)
    ) {
      return aligned
    }
  }
  return { journalTurns: turns, matchedPrefix }
}

function unansweredFailure(turn: AntigravityJournalTurn): boolean {
  return (
    turn.nativeCompletion?.outcome === 'failure' &&
    turn.turnItemIds.size === 1 &&
    !turn.hasAssistText &&
    !turn.hasNonText &&
    !turn.userTextEmpty
  )
}

// A failed send may never reach agy. Only shift onto the exact successful reply if the entire journal then fits.
function alignRecordedRetries(
  turns: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  matchedPrefix: number
): TranscriptMatch | undefined {
  let aligned: AntigravityJournalTurn[] | undefined
  let firstChange = turns.length
  for (let i = 1; i < turns.length; i++) {
    const turn = turns[i]!
    if (
      turns[i - 1]!.nativeCompletion?.outcome === 'failure' &&
      turn.nativeCompletion?.outcome === 'success' &&
      turn.assistTextDigest !== null
    ) {
      const priorTurns = aligned ?? turns
      for (let slot = (aligned?.length ?? i) - 1; slot >= 0; slot--) {
        const prior = priorTurns[slot]!
        if (!unansweredFailure(prior) || !samePrompt(prior, turn)) {
          break
        }
        const recorded = transcript[slot]
        if (
          recorded?.fullAssistDigest === turn.assistTextDigest &&
          antigravityExecutionMatches(turn, recorded)
        ) {
          aligned ??= turns.slice(0, slot)
          aligned.length = slot
          firstChange = Math.min(firstChange, slot)
          break
        }
      }
    }
    aligned?.push(turn)
  }
  if (!aligned || firstChange >= matchedPrefix) {
    return undefined
  }
  const lastNative = aligned.findLastIndex((turn) => !turn.importedOnly)
  if (lastNative >= transcript.length) {
    return undefined
  }
  // A later external repeat can make the original prompt-only prefix look complete.
  if (aligned.length < matchedPrefix) {
    const last = aligned[lastNative]?.nativeCompletion
    const end = last?.wakeups?.at(-1)?.completedAt ?? last?.completedAt
    const next = transcript[aligned.length]?.user?.observedAt
    if (end === undefined || next === undefined || next <= end) {
      return undefined
    }
  }
  let revisedImports: Set<number> | undefined
  for (let i = firstChange; i < aligned.length; i++) {
    const turn = aligned[i]!
    const recorded = transcript[i]
    const promptMatched = i < matchedPrefix && samePrompt(turns[i]!, turn)
    if (recorded && antigravityShiftedTurnsMatch(turn, recorded, promptMatched)) {
      continue
    }
    if (turn.importedOnly && recorded && antigravityExecutionMatches(turn, recorded)) {
      ;(revisedImports ??= new Set()).add(i)
      continue
    }
    if (i <= lastNative) {
      return undefined
    }
    // Only replace an imported suffix already scheduled for deletion by the original comparison.
    const original = turns.indexOf(turn)
    if (original < matchedPrefix) {
      return undefined
    }
    return { journalTurns: turns, matchedPrefix: original, importFrom: i, revisedImports }
  }
  return { journalTurns: aligned, matchedPrefix: aligned.length, revisedImports }
}
