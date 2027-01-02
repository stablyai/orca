import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Dimensions, Pressable, Text, View, type HostInstance } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue
} from 'react-native-reanimated'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { triggerEdgeBump } from '../../platform/haptics/haptics'
import { feedback, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { COMMIT_VELOCITY, projectedRelease } from '../motion/gesture-release-motion'
import type { SwipeRowAction } from './SwipeRowActions'
import { useTapAfterFlick } from './use-tap-after-flick'
import {
  ACTION_WIDTH,
  COMMIT_EXIT_MS,
  COMMIT_RESTORE_MS,
  DRAG_CLICK_WINDOW_MS,
  forgetLastSwiped,
  ROW_FLICK,
  ROW_SETTLE,
  rubberBand,
  takeLastSwiped,
  uncoveredStyle
} from './swiped-row'

/** `leaves`: acting takes the row out of its section, so it slides off first. */
export type FullSwipeAction = SwipeRowAction & { id: string; leaves?: boolean }

// How much of the row a left drag covers before letting go runs the last action, as Mail does.
const FULL_SHARE = 0.58
const FULL_MS = 200

/** A row with actions behind a left swipe; dragging on past them fills the row with the last one, which
 *  letting go runs. `leading` sits behind a right swipe. */
export function SwipeFullActions({
  leading,
  trailing,
  children
}: {
  leading?: SwipeRowAction
  trailing: readonly FullSwipeAction[]
  /** Gets a wrapper for the row's press (a tap on a swiped row closes it instead), and whether a drag has
   *  taken the touch, so the row no longer looks pressed. */
  children: (guardPress: (onPress: () => void) => () => void, dragged: boolean) => ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const swipe = useFullSwipe(leading !== undefined, trailing)
  const { filled, offset, run } = swipe
  return (
    <Animated.View style={swipe.collapseStyle}>
      {leading ? (
        <Animated.View style={[styles.leading, swipe.leadingStyle]}>
          <ActionFace action={leading} onPress={() => run(leading)} />
        </Animated.View>
      ) : null}
      {trailing.map((action, index) => (
        <TrailingAction
          key={action.id}
          offset={offset}
          filled={filled}
          index={index}
          count={trailing.length}
        >
          <ActionFace action={action} onPress={() => run(action)} />
        </TrailingAction>
      ))}
      {/* pan-y keeps the page scrolling vertically over the row on the web. */}
      <GestureDetector gesture={swipe.pan} touchAction="pan-y">
        <Animated.View style={swipe.rowStyle}>
          <View ref={swipe.box} collapsable={false}>
            {children(swipe.guardPress, swipe.dragged)}
          </View>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  )
}

/** The row's drag and what it moves. */
function useFullSwipe(hasLeading: boolean, trailing: readonly FullSwipeAction[]) {
  const reducedMotion = useReduceMotion()
  const reduced = useSharedValue(reducedMotion)
  useEffect(() => {
    reduced.value = reducedMotion
  }, [reduced, reducedMotion])
  const box = useRef<HostInstance>(null)
  const offset = useSharedValue(0)
  const start = useSharedValue(0)
  const rowWidth = useSharedValue(Dimensions.get('window').width)
  const rowHeight = useSharedValue(0)
  const collapsed = useSharedValue(-1)
  const exiting = useSharedValue(false)
  // The side a release goes to: 1 leading, -1 the actions, -2 the last one on its own.
  const side = useSharedValue(0)
  // 0 to 1 as the last action takes the whole swipe.
  const filled = useSharedValue(0)
  const dragEndedAt = useSharedValue(0)
  const [dragged, setDragged] = useState(false)
  const maxRight = hasLeading ? ACTION_WIDTH : 0
  const maxLeft = -ACTION_WIDTH * trailing.length
  const settle = useCallback(
    (to: number, velocity = 0, flicked = false) => {
      'worklet'
      return reduced.value
        ? withTiming(to, { duration: 0, reduceMotion: ReduceMotion.Never })
        : withSpring(to, {
            ...(flicked ? ROW_FLICK : ROW_SETTLE),
            velocity,
            reduceMotion: ReduceMotion.Never
          })
    },
    [reduced]
  )
  const [row] = useState(() => ({
    shut: () => {
      if (!exiting.value) {
        side.value = 0
        filled.value = withTiming(0, { duration: FULL_MS })
        offset.value = settle(0)
      }
    }
  }))
  useEffect(() => () => forgetLastSwiped(row), [row])
  const touched = useCallback(() => {
    takeLastSwiped(row)
    setDragged(false)
    // Read as the finger lands, so a list's rows keep no layout listener for a swipe that rarely comes.
    box.current?.measure((_x, _y, width, height) => {
      rowWidth.value = width
      rowHeight.value = height
    })
  }, [row, rowHeight, rowWidth])
  const run = useCallback(
    (action: Omit<FullSwipeAction, 'id'>) => {
      if (exiting.value) {
        return
      }
      if (!action.leaves) {
        row.shut()
        action.onPress()
        return
      }
      exiting.value = true
      const timing = {
        duration: reduced.value ? 0 : COMMIT_EXIT_MS,
        reduceMotion: ReduceMotion.Never
      }
      const height = rowHeight.value
      offset.value = withTiming(-rowWidth.value, timing)
      setTimeout(() => {
        collapsed.value = height
        collapsed.value = withTiming(0, timing)
      }, timing.duration)
      // Scheduled here so filtering or recycling the row cannot cancel an accepted swipe.
      setTimeout(action.onPress, timing.duration * 2)
      setTimeout(
        () => {
          collapsed.value = -1
          offset.value = 0
          filled.value = 0
          exiting.value = false
        },
        timing.duration * 2 + COMMIT_RESTORE_MS
      )
    },
    [collapsed, exiting, filled, offset, reduced, row, rowHeight, rowWidth]
  )
  const last = trailing.at(-1)
  const runLast = useCallback(() => {
    if (last) {
      run(last)
    }
  }, [last, run])
  // Horizontal only, so the list keeps scrolling under a vertical drag.
  const pan = useMemo(() => {
    const sideOf = (x: number) => {
      'worklet'
      // On a narrow row, still well past where the row rests with its actions showing.
      const full = Math.min(-rowWidth.value * FULL_SHARE, maxLeft - ACTION_WIDTH / 2)
      if (maxLeft < 0 && x < full) {
        return -2
      }
      return x < maxLeft / 2 ? -1 : maxRight > 0 && x > maxRight / 2 ? 1 : 0
    }
    return Gesture.Pan()
      .activeOffsetX([-12, 12])
      .failOffsetY([-10, 10])
      .onBegin(() => {
        start.value = offset.value
        side.value = sideOf(offset.value)
        runOnJS(touched)()
      })
      .onStart(() => {
        runOnJS(setDragged)(true)
      })
      .onUpdate((event) => {
        if (exiting.value) {
          return
        }
        const x = start.value + event.translationX
        offset.value =
          x > maxRight
            ? maxRight + (maxRight > 0 ? rubberBand(x - maxRight, rowWidth.value) : 0)
            : maxLeft < 0
              ? Math.max(x, -rowWidth.value)
              : Math.max(x, 0)
        const next = sideOf(offset.value)
        if (next !== side.value) {
          if ((next === -2) !== (side.value === -2)) {
            filled.value = withTiming(next === -2 ? 1 : 0, {
              duration: reduced.value ? 0 : FULL_MS
            })
          }
          side.value = next
          if (next !== 0) {
            runOnJS(triggerEdgeBump)()
          }
        }
      })
      .onEnd((event, success) => {
        if (exiting.value) {
          return
        }
        // oxlint-disable-next-line react/purity -- runs when the drag ends, never during render.
        dragEndedAt.value = Date.now()
        const velocity = event.velocityX
        if (success && side.value === -2) {
          runOnJS(runLast)()
          return
        }
        filled.value = withTiming(0, { duration: reduced.value ? 0 : FULL_MS })
        const flicked = Math.abs(velocity) > COMMIT_VELOCITY.row
        // One step per release: a shut row opens either way, an open one only shuts.
        const lowest = start.value > 0 ? 0 : maxLeft
        const highest = start.value < 0 ? 0 : maxRight
        const heading = flicked
          ? Math.sign(velocity)
          : sideOf(projectedRelease(offset.value, velocity))
        const rest = heading < 0 ? maxLeft : heading > 0 ? maxRight : 0
        offset.value = settle(Math.min(highest, Math.max(lowest, rest)), velocity, flicked)
      })
  }, [
    dragEndedAt,
    exiting,
    filled,
    maxLeft,
    maxRight,
    offset,
    reduced,
    rowWidth,
    runLast,
    settle,
    side,
    start,
    touched
  ])
  // A tap on an open row closes it, and the click a drag's release makes belongs to the drag.
  const guardPress = useCallback(
    (onPress: () => void) => () => {
      if (Date.now() - dragEndedAt.value < DRAG_CLICK_WINDOW_MS) {
        return
      }
      if (offset.value !== 0) {
        row.shut()
        return
      }
      onPress()
    },
    [dragEndedAt, offset, row]
  )
  return {
    box,
    dragged,
    filled,
    guardPress,
    offset,
    pan,
    run,
    ...useSwipeStyles(offset, collapsed)
  }
}

function useSwipeStyles(offset: SharedValue<number>, collapsed: SharedValue<number>) {
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }), [offset])
  const collapseStyle = useAnimatedStyle(
    () =>
      collapsed.value < 0
        ? { height: 'auto' as const, overflow: 'visible' as const }
        : { height: collapsed.value, overflow: 'hidden' as const },
    [collapsed]
  )
  const leadingStyle = useAnimatedStyle(
    () => ({
      ...uncoveredStyle(offset.value > 0, true),
      width: Math.max(ACTION_WIDTH, offset.value)
    }),
    [offset]
  )
  return { rowStyle, collapseStyle, leadingStyle }
}

/** One action, an even share of what the swipe uncovers until the last one takes it all. */
export function TrailingAction(props: {
  offset: SharedValue<number>
  filled: SharedValue<number>
  index: number
  count: number
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const { offset, filled, index, count } = props
  const style = useAnimatedStyle(() => {
    const open = Math.max(0, -offset.value)
    const share = Math.max(ACTION_WIDTH, open / count)
    const last = index === count - 1
    return {
      ...uncoveredStyle(open > 0, true),
      right: (count - 1 - index) * share,
      // A pixel over its neighbour, so no seam shows while they move.
      width: 1 + (last ? share + (Math.max(share, open) - share) * filled.value : share)
    }
  }, [offset, filled, index, count])
  return <Animated.View style={[styles.trailing, style]}>{props.children}</Animated.View>
}

export function ActionFace({ action, onPress }: { action: SwipeRowAction; onPress: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const Icon = action.icon
  const tap = useTapAfterFlick(onPress, false)
  return (
    <Pressable
      style={({ pressed }) => [
        styles.face,
        { backgroundColor: action.background },
        pressed && styles.facePressed
      ]}
      {...tap}
      accessibilityRole="button"
      accessibilityLabel={action.accessibilityLabel}
    >
      <Icon size={17} color={action.foreground} strokeWidth={2.2} />
      <Text style={[styles.faceText, { color: action.foreground }]} numberOfLines={1}>
        {action.label}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  leading: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  trailing: { position: 'absolute', top: 0, bottom: 0, overflow: 'hidden' },
  face: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  facePressed: { opacity: feedback.pressedOpacity },
  faceText: { fontSize: typography.metaSize, fontWeight: '600' }
}))
