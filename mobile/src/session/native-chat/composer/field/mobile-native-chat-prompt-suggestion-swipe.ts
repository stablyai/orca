/** Rightward travel before the swipe claims the touch, leaving taps and small jitters for TextInput. */
export const SUGGESTION_SWIPE_ACTIVATE_X = 12
/** Leftward travel fails immediately so back/sidebar/delete swipes never stall. */
export const SUGGESTION_SWIPE_FAIL_LEFT_X = -10
/** Vertical travel fails immediately so transcript scrolling stays responsive. */
export const SUGGESTION_SWIPE_FAIL_Y = 10
/** Left screen-edge zone reserved for iOS/Android back-navigation swipes. */
export const SUGGESTION_SWIPE_EDGE_GUARD_X = 20
/** Rightward drag distance that commits immediately, matching Gmail Smart Compose feel. */
export const SUGGESTION_SWIPE_COMMIT_DISTANCE = 40
/** Quick rightward flick velocity (pt/s) that commits on release once past the flick floor. */
export const SUGGESTION_SWIPE_FLICK_VELOCITY = 450
export const SUGGESTION_SWIPE_FLICK_MIN_DISTANCE = 16
/** Visual glide cap so the ghost text shifts subtly with the finger without leaving the field. */
export const SUGGESTION_SWIPE_MAX_SHIFT = 22

export function promptSuggestionSwipeProgress(translationX: number): number {
  'worklet'
  if (translationX <= 0) {
    return 0
  }
  return Math.min(1, translationX / SUGGESTION_SWIPE_COMMIT_DISTANCE)
}

export function promptSuggestionSwipeShift(translationX: number): number {
  'worklet'
  if (translationX <= 0) {
    return 0
  }
  return Math.min(SUGGESTION_SWIPE_MAX_SHIFT, translationX * 0.45)
}

export function shouldCommitPromptSuggestionSwipe(input: {
  translationX: number
  velocityX: number
  phase: 'update' | 'end'
  success?: boolean
  startedAtEdge: boolean
}): boolean {
  if (input.startedAtEdge) {
    return false
  }
  if (input.translationX >= SUGGESTION_SWIPE_COMMIT_DISTANCE) {
    return input.phase === 'update' || input.success === true
  }
  return (
    input.phase === 'end' &&
    input.success === true &&
    input.velocityX >= SUGGESTION_SWIPE_FLICK_VELOCITY &&
    input.translationX >= SUGGESTION_SWIPE_FLICK_MIN_DISTANCE
  )
}

export type ActiveComposerPromptSuggestionInput = {
  promptSuggestion?: string | null
  value: string
  attachmentCount: number
  isAttaching: boolean
  editing: boolean
  goalActive: boolean
  menuOpen: boolean
  disabled: boolean
  offline: boolean
  sendDisabled: boolean
  sending: boolean
  micLive: boolean
  hasDictationPreview: boolean
  hasStop: boolean
}

/** Returns the active ghost suggestion only when the composer is idle, empty, and unobstructed. */
export function activeComposerPromptSuggestion(
  input: ActiveComposerPromptSuggestionInput
): string | undefined {
  const suggestion = input.promptSuggestion
  if (
    !suggestion ||
    suggestion.trim() === '' ||
    input.value !== '' ||
    input.attachmentCount > 0 ||
    input.isAttaching ||
    input.editing ||
    input.goalActive ||
    input.menuOpen ||
    input.disabled ||
    input.offline ||
    input.sendDisabled ||
    input.sending ||
    input.micLive ||
    input.hasDictationPreview ||
    input.hasStop
  ) {
    return undefined
  }
  return suggestion
}
