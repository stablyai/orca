export const SUGGESTION_SWIPE_ACTIVATE_X = 12
export const SUGGESTION_SWIPE_FAIL_LEFT_X = -10
export const SUGGESTION_SWIPE_FAIL_Y = 10
// Leave the left edge free for iOS/Android back-navigation gestures.
export const SUGGESTION_SWIPE_EDGE_GUARD_X = 20
export const SUGGESTION_SWIPE_COMMIT_DISTANCE = 40
export const SUGGESTION_SWIPE_FLICK_VELOCITY = 450
export const SUGGESTION_SWIPE_FLICK_MIN_DISTANCE = 16
export const SUGGESTION_SWIPE_MAX_SHIFT = 22

export function promptSuggestionSwipeProgress(translationX: number): number {
  'worklet'
  return translationX <= 0 ? 0 : Math.min(1, translationX / SUGGESTION_SWIPE_COMMIT_DISTANCE)
}

export function promptSuggestionSwipeShift(translationX: number): number {
  'worklet'
  return translationX <= 0 ? 0 : Math.min(SUGGESTION_SWIPE_MAX_SHIFT, translationX * 0.45)
}

export function shouldCommitPromptSuggestionSwipe(input: {
  translationX: number
  velocityX: number
  success: boolean
  startedAtEdge: boolean
}): boolean {
  if (input.startedAtEdge || !input.success) {
    return false
  }
  return (
    input.translationX >= SUGGESTION_SWIPE_COMMIT_DISTANCE ||
    (input.velocityX >= SUGGESTION_SWIPE_FLICK_VELOCITY &&
      input.translationX >= SUGGESTION_SWIPE_FLICK_MIN_DISTANCE)
  )
}
