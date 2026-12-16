import {
  antigravityRewindIsConfirmed,
  antigravityTurnsMatch,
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

/** Omit an unanswered steer only if doing so shortens the tail that would be rewound. */
export function matchAntigravityTranscript(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  isFullTranscript = true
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
  const turns = kept ?? journalTurns
  if (isFullTranscript && matchedPrefix > 0 && matchedPrefix < turns.length) {
    const aligned = alignRecordedRetries(turns, transcriptTurns, matchedPrefix)
    if (aligned && antigravityRewindIsConfirmed(turns, transcriptTurns, matchedPrefix)) {
      return { journalTurns: aligned, matchedPrefix: aligned.length }
    }
  }
  return { journalTurns: turns, matchedPrefix }
}

function unansweredFailure(turn: AntigravityJournalTurn): boolean {
  return (
    turn.nativeOutcome === 'failure' &&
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
): AntigravityJournalTurn[] | undefined {
  let aligned: AntigravityJournalTurn[] | undefined
  let firstChange = turns.length
  for (let i = 1; i < turns.length; i++) {
    const turn = turns[i]!
    if (turn.nativeOutcome === 'success' && turn.assistTextDigest !== null) {
      const priorTurns = aligned ?? turns
      for (let slot = (aligned?.length ?? i) - 1; slot >= 0; slot--) {
        const prior = priorTurns[slot]!
        if (!unansweredFailure(prior) || !samePrompt(prior, turn)) {
          break
        }
        if (transcript[slot]?.fullAssistDigest === turn.assistTextDigest) {
          aligned ??= turns.slice(0, slot)
          aligned.length = slot
          firstChange = Math.min(firstChange, slot)
          break
        }
      }
    }
    aligned?.push(turn)
  }
  if (
    !aligned ||
    firstChange >= matchedPrefix ||
    aligned.length < matchedPrefix ||
    aligned.length > transcript.length
  ) {
    return undefined
  }
  for (let i = firstChange; i < aligned.length; i++) {
    if (!antigravityTurnsMatch(aligned[i]!, transcript[i]!)) {
      return undefined
    }
  }
  return aligned
}
