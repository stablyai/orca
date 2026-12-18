import { createAntigravityPromptMatchCache } from './antigravity-transcript-prompt-digests'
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

/** Omit an unanswered steer only if doing so shortens the tail that would be rewound. */
export function matchAntigravityTranscript(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number } {
  if (!journalTurns.some((turn) => turn.unansweredSteer)) {
    return {
      journalTurns,
      matchedPrefix: findAntigravityReconcileMatchedPrefix(journalTurns, transcriptTurns)
    }
  }
  const cache = createAntigravityPromptMatchCache()
  let matchedPrefix = findAntigravityReconcileMatchedPrefix(journalTurns, transcriptTurns, 0, cache)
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
        cache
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
