import {
  alignOptionalAntigravityTurns,
  hasDirtyFailureInPrefix,
  type AntigravityTranscriptMatch
} from './antigravity-transcript-optional-alignment'
import {
  createAntigravityPromptMatchCache,
  type AntigravityPromptMatchCache
} from './antigravity-transcript-prompt-digests'
import {
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

export type { AntigravityTranscriptMatch }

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
  cache: AntigravityPromptMatchCache
): { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number } {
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

/** Omit unrecorded steers or output-less failed turns when doing so avoids false rewinds. */
export function matchAntigravityTranscript(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): AntigravityTranscriptMatch {
  const hasFailures = journalTurns.some((turn) => turn.unrecordedFailure === true)
  if (!hasFailures && !journalTurns.some((turn) => turn.unansweredSteer)) {
    return {
      journalTurns,
      matchedPrefix: findAntigravityReconcileMatchedPrefix(journalTurns, transcriptTurns)
    }
  }
  const cache = createAntigravityPromptMatchCache()
  const base = matchAntigravitySteers(journalTurns, transcriptTurns, cache)
  if (!hasFailures) {
    if (
      base.matchedPrefix === base.journalTurns.length ||
      !base.journalTurns.some(
        (turn, i) => i >= base.matchedPrefix && !turn.importedOnly && turn.hasAssistText
      )
    ) {
      return base
    }
    // Removing one missing steer can shorten the prefix even when removing both restores the reply.
    return alignOptionalAntigravityTurns(journalTurns, transcriptTurns, base, cache, 'exact')
  }
  const dirty = hasDirtyFailureInPrefix(base.journalTurns, transcriptTurns, base.matchedPrefix)
  if (base.matchedPrefix === base.journalTurns.length && !dirty) {
    return base
  }
  // Fast path for trailing unrecorded failures at rest without allocating DP state.
  if (
    base.matchedPrefix === transcriptTurns.length &&
    !dirty &&
    base.journalTurns.slice(base.matchedPrefix).every((turn) => turn.unrecordedFailure === true)
  ) {
    return {
      journalTurns: base.journalTurns.slice(0, base.matchedPrefix),
      matchedPrefix: base.matchedPrefix
    }
  }
  return alignOptionalAntigravityTurns(journalTurns, transcriptTurns, base, cache)
}
