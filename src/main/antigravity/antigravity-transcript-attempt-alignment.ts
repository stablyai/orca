import {
  antigravityAssistantsMatch,
  antigravityUserPromptsMatch,
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

/** Judge missing steers after aligning failures, or a recorded steer can look like an extra turn. */
export function alignAntigravityJournalAttempts(
  turns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): readonly AntigravityJournalTurn[] {
  let kept = turns
  let aligned = withoutUnrecordedFailedAttempts(kept, transcriptTurns)
  const steers = turns.filter((turn) => turn.unansweredSteer)
  const rewound = (candidate: readonly AntigravityJournalTurn[]): number =>
    candidate.length - findAntigravityReconcileMatchedPrefix(candidate, transcriptTurns)
  let keptRewound = steers.length > 0 ? rewound(aligned) : 0
  for (const steer of steers) {
    if (keptRewound === 0) {
      break
    }
    const without = kept.filter((turn) => turn !== steer)
    // A missing steer can itself separate the failed attempt from its successful retry.
    const withoutAligned = withoutUnrecordedFailedAttempts(without, transcriptTurns)
    const withoutRewound = rewound(withoutAligned)
    if (withoutRewound < keptRewound) {
      kept = without
      aligned = withoutAligned
      keptRewound = withoutRewound
    }
  }
  return aligned
}

/** Keep failed attempts in the journal, but do not let an unrecorded attempt consume a retry. */
function withoutUnrecordedFailedAttempts(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): readonly AntigravityJournalTurn[] {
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
