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

// Same-prompt retries can be the only attempt agy recorded, even after tool or reasoning output.
function withRecordedRetries(
  turns: readonly AntigravityJournalTurn[]
): readonly AntigravityJournalTurn[] {
  let marked: AntigravityJournalTurn[] | undefined
  // One map per run of identical prompts. Only answers after the failed attempt count.
  let answers: Map<string, number> | undefined
  let following: AntigravityJournalTurn | undefined
  for (let i = turns.length - 2; i >= 0; i--) {
    const turn = turns[i]!
    const next = (marked ?? turns)[i + 1]!
    if (
      !turn.failedAttempt ||
      turn.unansweredSteer ||
      next.importedOnly ||
      !samePrompt(turn, next)
    ) {
      answers = undefined
      following = !next.importedOnly && !samePrompt(turn, next) ? next : undefined
      continue
    }
    if (next.hasAssistText && next.assistTextDigest && !answers?.has(next.assistTextDigest)) {
      answers ??= new Map()
      answers.set(next.assistTextDigest, i + 1)
    }
    if (answers || following) {
      marked ??= turns.slice()
      marked[i] = { ...turn, recordedRetry: { answers, index: i, following } }
    }
  }
  return marked ?? turns
}

/** Omit unrecorded steers or failed attempts when doing so avoids false rewinds. */
export function matchAntigravityTranscript(
  turns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): AntigravityTranscriptMatch {
  const journalTurns = withRecordedRetries(turns)
  const hasFailures =
    journalTurns !== turns || journalTurns.some((turn) => turn.unrecordedFailure === true)
  if (!hasFailures && !journalTurns.some((turn) => turn.unansweredSteer)) {
    return {
      journalTurns,
      matchedPrefix: findAntigravityReconcileMatchedPrefix(journalTurns, transcriptTurns)
    }
  }
  const cache = createAntigravityPromptMatchCache()
  const base = matchAntigravitySteers(journalTurns, transcriptTurns, cache)
  if (!hasFailures) {
    return base
  }
  const dirty = hasDirtyFailureInPrefix(
    base.journalTurns,
    transcriptTurns,
    base.matchedPrefix,
    cache
  )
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
