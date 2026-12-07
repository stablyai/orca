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
  enabled: boolean
  collapsed: boolean
  suggestion: string | undefined
  onAccept: () => void
  /** Runs on touch release after a mid-drag commit so iOS WebViews open the keyboard in touchend. */
  onCommitRelease?: () => void
}) {
  const { enabled, collapsed, suggestion, onAccept, onCommitRelease } = input
  const reducedMotion = useReduceMotion()
  const dragX = useSharedValue(0)
  const onAcceptRef = useRef(onAccept)
  const onCommitReleaseRef = useRef(onCommitRelease)
  const committedRef = useRef(false)
  const startedAtEdgeRef = useRef(false)
  useLayoutEffect(() => {
    onAcceptRef.current = onAccept
    onCommitReleaseRef.current = onCommitRelease
  }, [onAccept, onCommitRelease])
  useEffect(() => {
    cancelAnimation(dragX)
    dragX.value = 0
    committedRef.current = false
  }, [dragX, enabled, suggestion])

  const gesture = useMemo(() => {
    const settleBack = () => {
      dragX.value = reducedMotion
        ? 0
        : withSpring(0, { ...SETTLE_SPRING, reduceMotion: ReduceMotion.Never })
    }
    const commit = () => {
      committedRef.current = true
      cancelAnimation(dragX)
      dragX.value = 0
      triggerEdgeBump()
      onAcceptRef.current()
    }
    const pan = Gesture.Pan()
      .runOnJS(true)
      .enabled(enabled)
      .activeOffsetX(SUGGESTION_SWIPE_ACTIVATE_X)
      .failOffsetX(SUGGESTION_SWIPE_FAIL_LEFT_X)
      .failOffsetY([-SUGGESTION_SWIPE_FAIL_Y, SUGGESTION_SWIPE_FAIL_Y])
      .onBegin((event) => {
        startedAtEdgeRef.current = event.absoluteX < SUGGESTION_SWIPE_EDGE_GUARD_X
        committedRef.current = false
      })
      .onStart(() => {
        cancelAnimation(dragX)
      })
      .onUpdate((event) => {
        if (committedRef.current || startedAtEdgeRef.current) {
          return
        }
        dragX.value = Math.max(0, event.translationX)
        if (
          shouldCommitPromptSuggestionSwipe({
            translationX: event.translationX,
            velocityX: event.velocityX,
            phase: 'update',
            startedAtEdge: startedAtEdgeRef.current
          })
        ) {
          commit()
        }
      })
      .onEnd((event, success) => {
        if (committedRef.current) {
          onCommitReleaseRef.current?.()
          return
        }
        if (
          shouldCommitPromptSuggestionSwipe({
            translationX: event.translationX,
            velocityX: event.velocityX,
            phase: 'end',
            success,
            startedAtEdge: startedAtEdgeRef.current
          })
        ) {
          commit()
          return
        }
        settleBack()
      })
      .onFinalize(() => {
        if (!committedRef.current && dragX.value !== 0) {
          settleBack()
        }
      })
    // Collapsed pill is centered in a 56pt bar; vertical hitSlop catches thumb swipes near its edges.
    return collapsed ? pan.hitSlop({ top: 10, bottom: 10 }) : pan
  }, [collapsed, dragX, enabled, reducedMotion])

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
