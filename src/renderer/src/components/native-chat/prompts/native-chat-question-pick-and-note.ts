// A non-option index marking the typed text as part of the answer, alone or, where a pick takes a
// note, beside a pick.
export const TYPED_ANSWER = -1

/** Adds the typed text to a step's answer: beside its picks where the step takes both, else alone. */
export function withNativeChatQuestionTypedAnswer(
  selections: number[][],
  qi: number,
  takesPickAndNote: boolean
): number[][] {
  return selections.map((s, i) =>
    i === qi && !s.includes(TYPED_ANSWER) ? [...(takesPickAndNote ? s : []), TYPED_ANSWER] : s
  )
}

/**
 * A step's choices as the card shows and sends them. A pick kept beside a typed note (from when the
 * host took notes, or a reopened tab's memory) waits while a single pick takes no note: the typed note
 * answers alone, as the field shows it, and an empty note leaves the pick. The kept choices stay as
 * they are, so the pick and its note return together once the host takes notes again.
 */
export function nativeChatQuestionShownPicks(
  kept: number[],
  takesPickAndNote: boolean,
  hasTypedText: boolean
): number[] {
  const holdsPair = kept.includes(TYPED_ANSWER) && kept.some((choice) => choice !== TYPED_ANSWER)
  return holdsPair && !takesPickAndNote && hasTypedText ? [TYPED_ANSWER] : kept
}
