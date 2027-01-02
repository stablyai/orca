// Matches chats whose image-only prompts may be missing because Orca did not read them before.

import type { AntigravityTranscriptMatch } from './antigravity-transcript-optional-alignment'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import {
  antigravityRewindIsConfirmed,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn,
  type DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'
import { finalizeTranscriptTurn } from './antigravity-transcript-turn-overlay'

type TranscriptView = {
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  matched: AntigravityTranscriptMatch
}

const isImageOnly = (turn: AntigravityTranscriptTurn) => turn.user?.fullText === ''

const unmatchedTurns = ({ matched }: TranscriptView) =>
  matched.journalTurns.length - matched.matchedPrefix

/** Joins the replies of image-only turns the chat does not hold to the turn before, as such chats saved them. */
function foldImageOnlyTurns(
  turns: readonly AntigravityTranscriptTurn[],
  isHeld: (index: number) => boolean
): AntigravityTranscriptTurn[] {
  const folded: AntigravityTranscriptTurn[] = []
  const joined = new Map<number, DecodedAntigravityStep[]>()
  for (const turn of turns) {
    const last = folded.length - 1
    if (!isImageOnly(turn) || isHeld(folded.length)) {
      folded.push(turn)
    } else if (last >= 0) {
      const steps = joined.get(last) ?? [...folded[last]!.steps]
      steps.push(...turn.steps)
      joined.set(last, steps)
    } else if (turn.assistants.length > 0) {
      folded.push({ ...turn, user: null })
    }
  }
  joined.forEach((steps, index) => {
    folded[index] = finalizeTranscriptTurn(folded[index]!.user, steps)
  })
  return folded
}

/** Picks the view that removes the fewest saved turns, and never more than one without image-only turns. */
export function matchAntigravityImageOnlyTurns(
  journalTurns: readonly AntigravityJournalTurn[],
  turns: readonly AntigravityTranscriptTurn[]
): TranscriptView {
  const match = (transcriptTurns: readonly AntigravityTranscriptTurn[]): TranscriptView => ({
    transcriptTurns,
    matched: matchAntigravityTranscript(journalTurns, transcriptTurns)
  })
  const asRead = match(turns)
  if (unmatchedTurns(asRead) === 0 || !turns.some(isImageOnly)) {
    return asRead
  }
  const aligned = match(
    foldImageOnlyTurns(turns, (index) => {
      const saved = journalTurns[index]
      return !saved || (saved.hasNonText && saved.userTextEmpty)
    })
  )
  if (unmatchedTurns(aligned) === 0) {
    return aligned
  }
  const withoutImages = match(foldImageOnlyTurns(turns, () => false))
  const { matched, transcriptTurns } = withoutImages
  if (
    matched.alignmentBudgetExceeded ||
    !antigravityRewindIsConfirmed(matched.journalTurns, transcriptTurns, matched.matchedPrefix)
  ) {
    return withoutImages
  }
  return [aligned, withoutImages].reduce(
    (best, view) => (unmatchedTurns(view) < unmatchedTurns(best) ? view : best),
    asRead
  )
}
