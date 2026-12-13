import {
  antigravityAssistantsMatch,
  antigravityUserPromptsMatch,
  withoutUnrecordedAntigravitySteers,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

/** Keep failed attempts in the journal, but do not let an unrecorded attempt consume a retry. */
export function alignAntigravityJournalAttempts(
  turns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): readonly AntigravityJournalTurn[] {
  const journalTurns = withoutUnrecordedAntigravitySteers(turns, transcriptTurns)
  let kept: AntigravityJournalTurn[] | undefined
  let failureEnd = 0
  let transcriptIndex = 0
  for (let index = 0; index < journalTurns.length; index++) {
    const transcriptTurn = transcriptTurns[transcriptIndex]
    if (journalTurns[index]!.unansweredFailedAttempt && transcriptTurn) {
      failureEnd = Math.max(failureEnd, index)
      while (journalTurns[failureEnd]?.unansweredFailedAttempt) {
        failureEnd++
      }
      const retry = journalTurns[failureEnd]
      // A failure alone cannot prove missing delivery. Require the following native reply to
      // match both the provider prompt and its full/bounded assistant digest at this position.
      if (
        retry &&
        !retry.importedOnly &&
        retry.hasAssistText &&
        antigravityUserPromptsMatch(retry, transcriptTurn) &&
        antigravityAssistantsMatch(retry, transcriptTurn)
      ) {
        kept ??= journalTurns.slice(0, index)
        index = failureEnd
      }
    }
    const turn = journalTurns[index]!
    kept?.push(turn)
    if (!transcriptTurn || !antigravityUserPromptsMatch(turn, transcriptTurn)) {
      kept?.push(...journalTurns.slice(index + 1))
      break
    }
    transcriptIndex++
  }
  return kept ?? journalTurns
}
