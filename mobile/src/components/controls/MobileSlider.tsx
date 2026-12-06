import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Platform, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { triggerSelection } from '../../platform/haptics/haptics'
import { View as CssView } from '../../ui/primitives'
export type MobileSliderProps = {
  value: number
  min: number
  max: number
  step?: number
  /** Each step the thumb crosses, so a preview can follow the drag. */
  onValueChange: (value: number) => void
  /** Once per drag, tap or accessibility step, for work that should not run every step. */
  onSlidingComplete?: (value: number) => void
  accessibilityLabel: string
  /** Spoken in place of the bare number, e.g. "13 points". */
  accessibilityValueText?: string
  disabled?: boolean
  testID?: string
}

// Paper has no slider; it's drawn from Paper tokens: Switch's 27 knob on a raised surface, a 4 fill
// track filled in brand like the Switch's on state.
const THUMB = 27
const HEIGHT = 44
const WEB = Platform.OS === 'web'

/**
 * A stepped slider drawn like iOS's: a thin track filled in brand up to a round thumb.
 * JS-thread gestures: the page bundle has no worklet plugin. The thumb and fill read one shared
 * value, so a step moves them without waiting for the screen's re-render.
 */
export function MobileSlider({
  value,
  min,
  max,
  step = 1,
  onValueChange,
  onSlidingComplete,
  accessibilityLabel,
  accessibilityValueText,
  disabled = false,
  testID
}: MobileSliderProps) {
  const [width, setWidth] = useState(0)
  const thumbX = useSharedValue(0)
  const live = useRef({ value, width, onValueChange, onSlidingComplete })
  live.current.width = width
  live.current.onValueChange = onValueChange
  live.current.onSlidingComplete = onSlidingComplete
  live.current.value = value

  const gesture = useMemo(() => {
    const valueAt = (x: number): number => {
      const travel = live.current.width - THUMB
      if (travel <= 0) {
        return live.current.value
      }
      const fraction = Math.min(1, Math.max(0, (x - THUMB / 2) / travel))
      const stepped = min + Math.round((fraction * (max - min)) / step) * step
      return Math.min(max, Math.max(min, Number(stepped.toFixed(6))))
    }
    const moveTo = (x: number): void => {
      const next = valueAt(x)
      if (next !== live.current.value) {
        live.current.value = next
        // The thumb moves with the finger now, not after the screen re-renders with the new value.
        thumbX.value = thumbOffset(next, min, max, live.current.width)
        triggerSelection()
        live.current.onValueChange(next)
      }
    }
    const complete = (): void => live.current.onSlidingComplete?.(live.current.value)
    // Horizontal-only activation leaves vertical drags to the screen's scroll view.
    const pan = Gesture.Pan()
      .runOnJS(true)
      .enabled(!disabled)
      .activeOffsetX([-4, 4])
      .failOffsetY([-12, 12])
      .onStart((event) => moveTo(event.x))
      .onUpdate((event) => moveTo(event.x))
      .onEnd(complete)
    const tap = Gesture.Tap()
      .runOnJS(true)
      .enabled(!disabled)
      .onEnd((event, success) => {
        if (success) {
          moveTo(event.x)
          complete()
        }
      })
    return Gesture.Race(pan, tap)
  }, [disabled, max, min, step, thumbX])

  const thumbLeft = thumbOffset(value, min, max, width)
  useLayoutEffect(() => {
    thumbX.value = thumbLeft
  }, [thumbX, thumbLeft])
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const thumbStyle = useAnimatedStyle(
    () => ({ transform: [{ translateX: thumbX.value }] }),
    [thumbX]
  )
  const fillStyle = useAnimatedStyle(() => ({ width: thumbX.value }), [thumbX])

  const stepTo = (target: number): void => {
    const next = Math.min(max, Math.max(min, Number(target.toFixed(6))))
    if (next !== value) {
      onValueChange(next)
      onSlidingComplete?.(next)
    }
  }
  const stepBy = (direction: 1 | -1): void => stepTo(value + direction * step)
  // React Native Web drops accessibility actions, so a page slider takes keys instead.
  const keyTarget = (key: string): number | null => {
    switch (key) {
      case 'ArrowRight':
      case 'ArrowUp':
        return value + step
      case 'ArrowLeft':
      case 'ArrowDown':
        return value - step
      case 'Home':
        return min
      case 'End':
        return max
      default:
        return null
    }
  }

  return (
    <GestureDetector gesture={gesture} touchAction="pan-y">
      <View
        // The gesture's own view stays a plain View; Paper's disabled dim is the Switch's 50%.
        style={disabled ? DISABLED_ROOT : ROOT}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled }}
        accessibilityValue={{ min, max, now: value, text: accessibilityValueText }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'increment') {
            stepBy(1)
          } else if (event.nativeEvent.actionName === 'decrement') {
            stepBy(-1)
          }
        }}
        focusable={WEB && !disabled}
        onKeyDown={
          WEB && !disabled
            ? (event) => {
                const target = keyTarget(event.nativeEvent.key)
                if (target !== null) {
                  event.preventDefault()
                  stepTo(target)
                }
              }
            : undefined
        }
        testID={testID}
      >
        <CssView className="mx-[13.5px] h-1 flex-row overflow-hidden rounded-full bg-fill">
          {/* Animated views carry only the animated values; the drawn parts take classes. */}
          <Animated.View style={fillStyle}>
            <CssView className="h-1 bg-brand" />
          </Animated.View>
        </CssView>
        <Animated.View style={[THUMB_SLOT, thumbStyle]}>
          <CssView className="size-[27px] rounded-full bg-popover shadow-menu" />
        </Animated.View>
      </View>
    </GestureDetector>
  )
}

function thumbOffset(value: number, min: number, max: number, width: number): number {
  const fraction = max > min ? (Math.min(max, Math.max(min, value)) - min) / (max - min) : 0
  return Math.max(0, width - THUMB) * fraction
}

const THUMB_SLOT = { position: 'absolute', top: (HEIGHT - THUMB) / 2, left: 0 } as const
const ROOT = { height: HEIGHT, justifyContent: 'center' } as const
const DISABLED_ROOT = { ...ROOT, opacity: 0.5 } as const
