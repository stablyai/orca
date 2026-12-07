import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { Gesture } from 'react-native-gesture-handler'
import {
  ReduceMotion,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring
} from 'react-native-reanimated'
import { SETTLE_SPRING } from '../../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { triggerEdgeBump } from '../../../../platform/haptics/haptics'
import {
  SUGGESTION_SWIPE_ACTIVATE_X,
  SUGGESTION_SWIPE_COMMIT_DISTANCE,
  SUGGESTION_SWIPE_EDGE_GUARD_X,
  SUGGESTION_SWIPE_FAIL_LEFT_X,
  SUGGESTION_SWIPE_FAIL_Y,
  promptSuggestionSwipeProgress,
  promptSuggestionSwipeShift,
  shouldCommitPromptSuggestionSwipe
} from './mobile-native-chat-prompt-suggestion-swipe'

const HINT_EXTRA_SHIFT = 6
const REST_TEXT_OPACITY = 0.9
const REST_HINT_OPACITY = 0.55

export function useMobileNativeChatPromptSuggestionSwipe(input: {
  suggestion: string | undefined
  onAccept: (suggestion: string) => void
}) {
  const { suggestion, onAccept } = input
  const enabled = suggestion !== undefined
  const reducedMotion = useReduceMotion()
  const dragX = useSharedValue(0)
  const onAcceptRef = useRef(onAccept)
  const suggestionRef = useRef(suggestion)
  const capturedSuggestionRef = useRef<string | undefined>(undefined)
  const crossedCommitRef = useRef(false)
  const startedAtEdgeRef = useRef(false)
  useLayoutEffect(() => {
    onAcceptRef.current = onAccept
    suggestionRef.current = suggestion
  }, [onAccept, suggestion])
  useEffect(() => {
    if (!enabled) {
      capturedSuggestionRef.current = undefined
      crossedCommitRef.current = false
    }
    if (!capturedSuggestionRef.current) {
      cancelAnimation(dragX)
      dragX.value = 0
    }
  }, [dragX, enabled, suggestion])

  const gesture = useMemo(() => {
    const settleBack = () => {
      dragX.value = reducedMotion
        ? 0
        : withSpring(0, { ...SETTLE_SPRING, reduceMotion: ReduceMotion.Never })
    }
    return Gesture.Pan()
      .runOnJS(true)
      .enabled(enabled)
      .activeOffsetX(SUGGESTION_SWIPE_ACTIVATE_X)
      .failOffsetX(SUGGESTION_SWIPE_FAIL_LEFT_X)
      .failOffsetY([-SUGGESTION_SWIPE_FAIL_Y, SUGGESTION_SWIPE_FAIL_Y])
      .onBegin((event) => {
        startedAtEdgeRef.current = event.absoluteX < SUGGESTION_SWIPE_EDGE_GUARD_X
        // Snapshot the text the user touched so a concurrent host update cannot swap it mid-swipe.
        capturedSuggestionRef.current = suggestionRef.current
        crossedCommitRef.current = false
      })
      .onStart(() => {
        cancelAnimation(dragX)
      })
      .onUpdate((event) => {
        if (!capturedSuggestionRef.current || startedAtEdgeRef.current) {
          return
        }
        dragX.value = Math.max(0, event.translationX)
        const crossed = event.translationX >= SUGGESTION_SWIPE_COMMIT_DISTANCE
        if (crossed && !crossedCommitRef.current) {
          triggerEdgeBump()
        }
        crossedCommitRef.current = crossed
      })
      .onEnd((event, success) => {
        const captured = capturedSuggestionRef.current
        capturedSuggestionRef.current = undefined
        if (
          captured &&
          shouldCommitPromptSuggestionSwipe({
            translationX: event.translationX,
            velocityX: event.velocityX,
            success,
            startedAtEdge: startedAtEdgeRef.current
          })
        ) {
          if (!crossedCommitRef.current) {
            triggerEdgeBump()
          }
          crossedCommitRef.current = false
          cancelAnimation(dragX)
          dragX.value = 0
          // Insert and focus on release so iOS WKWebView treats focus() as user-activated.
          onAcceptRef.current(captured)
          return
        }
        crossedCommitRef.current = false
        settleBack()
      })
      .onFinalize(() => {
        capturedSuggestionRef.current = undefined
        crossedCommitRef.current = false
        if (dragX.value !== 0) {
          settleBack()
        }
      })
  }, [dragX, enabled, reducedMotion])

  // Web has no worklet plugin; mapper hooks need explicit dependency lists.
  const textStyle = useAnimatedStyle(() => {
    const progress = promptSuggestionSwipeProgress(dragX.value)
    const shift = reducedMotion ? 0 : promptSuggestionSwipeShift(dragX.value)
    return {
      transform: [{ translateX: shift }],
      opacity: REST_TEXT_OPACITY + progress * (1 - REST_TEXT_OPACITY)
    }
  }, [dragX, reducedMotion])

  const hintStyle = useAnimatedStyle(() => {
    const progress = promptSuggestionSwipeProgress(dragX.value)
    return {
      transform: [{ translateX: reducedMotion ? 0 : progress * HINT_EXTRA_SHIFT }],
      opacity: REST_HINT_OPACITY + progress * (1 - REST_HINT_OPACITY)
    }
  }, [dragX, reducedMotion])

  return { gesture, textStyle, hintStyle }
}
