import type { BotLookAroundStore } from './bot-look-around-store'

export type BotCloseReviewState = {
  sourceSessionId: string
  sessionId: string
  startedAt: number
  inputVersion?: string
  status?: 'pending' | 'completed' | 'failed'
  settled?: boolean
}

export function botReadOnlySession(
  id: string,
  lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'> &
    Partial<Pick<BotLookAroundStore, 'botOfCloseReview'>>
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
