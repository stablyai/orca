export type BotCloseReviewState = {
  sourceSessionId: string
  sessionId: string
  startedAt: number
  inputVersion?: string
  status?: 'pending' | 'completed' | 'failed'
  settled?: boolean
}

type BotReadOnlySessionLookup = {
  botOfLook(id: string): string | null
  botOfTidyUp(id: string): string | null
  botOfCloseReview?(id: string): string | null
}

export function botReadOnlySession(
  id: string,
  lookAround: BotReadOnlySessionLookup
): 'look-around' | 'reply-only' | 'close-review' | null {
  if (lookAround.botOfLook(id) !== null) {
    return 'look-around'
  }
  if (lookAround.botOfTidyUp(id) !== null) {
    return 'reply-only'
  }
  return typeof lookAround.botOfCloseReview === 'function' &&
    lookAround.botOfCloseReview(id) !== null
    ? 'close-review'
    : null
}
