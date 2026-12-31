import type { LucideIcon } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Dimensions, I18nManager, Pressable, Text } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { feedback, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useBackFromEdgeOnly } from '../../navigation/use-back-from-edge-only'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { triggerEdgeBump } from '../../platform/haptics/haptics'
import { SETTLE_SPRING } from '../motion/sheet-motion-values'
import {
  COMMIT_VELOCITY,
  FLICK_SPRING,
  projectedRelease,
  RUBBER_BAND
} from '../motion/gesture-release-motion'

// The width an action uncovers; a release heading past half of it settles open.
const ACTION_WIDTH = 84
// A row is smaller than a sheet or the side panel, so it settles a little sooner; it never
// swings past where it rests, which would bare a sliver of the side with no action.
const ROW_SETTLE = { ...SETTLE_SPRING, duration: 300, overshootClamping: true }
const ROW_FLICK = { ...FLICK_SPRING, duration: 300 }
const DRAG_CLICK_WINDOW_MS = 400
// How far left a committing row is dragged before letting go runs its action, and its slide off after.
const COMMIT_DISTANCE = 110
const COMMIT_EXIT_MS = 160
const COMMIT_RESTORE_MS = 400

type SwipeRow = { shut: () => void }

// One open row at a time: touching a row shuts the one last swiped.
let lastSwipedRow: SwipeRow | null = null

function takeLastSwiped(row: SwipeRow): void {
  if (lastSwipedRow !== row) {
    lastSwipedRow?.shut()
    lastSwipedRow = row
  }
}

/** Shuts the row left open, e.g. as its list starts scrolling. */
export function closeSwipedRow(): void {
  lastSwipedRow?.shut()
  lastSwipedRow = null
}

function forgetLastSwiped(row: SwipeRow): void {
  if (lastSwipedRow === row) {
    lastSwipedRow = null
  }
}

// iOS's rubber band: the further past the actions, the less of the drag the row follows.
function rubberBand(overshoot: number, rowWidth: number): number {
  'worklet'
  const band = RUBBER_BAND.edge
  return (overshoot * rowWidth * band) / (rowWidth + band * overshoot)
}

export type SwipeRowAction = {
  label: string
  accessibilityLabel: string
  icon: LucideIcon
  background: string
  foreground: string
  onPress: () => void
}

/**
 * A row that slides to uncover an action: `leading` behind a right swipe, `trailing` (one, or a few
 * side by side) behind a left one. Tapping the uncovered action runs it. Rows without either action
 * render as they are; gaining or losing both remounts the row.
 */
const PASSTHROUGH_GUARD = (onPress: () => void) => onPress

export function SwipeRowActions({
  leading,
  trailing,
  trailingCommits = false,
  enabled = true,
  children
}: {
  leading?: SwipeRowAction
  trailing?: SwipeRowAction | readonly SwipeRowAction[]
  /** A left swipe past the line runs the one trailing action itself, which must remove the row; short of it, the row springs back. */
  trailingCommits?: boolean
  enabled?: boolean
  /**
   * Gets a wrapper for the row's press (a tap on a swiped row closes it instead), and one for a
   * control on the row that should still act on an open row but not on a drag's release.
   */
  children: (
    guardPress: (onPress: () => void) => () => void,
    guardDragRelease: (onPress: () => void) => () => void
  ) => ReactNode
}) {
  const trailingActions = useMemo(
    () => (trailing === undefined ? [] : Array.isArray(trailing) ? trailing : [trailing]),
    [trailing]
  )
  // Skip Reanimated shared values, animated styles, and Gesture.Pan entirely on rows with no swipe actions.
  if (!leading && trailingActions.length === 0) {
    return children(PASSTHROUGH_GUARD, PASSTHROUGH_GUARD)
  }
  return (
    <SwipeRowActionsInner
      leading={leading}
      trailingActions={trailingActions}
      commits={trailingCommits && trailingActions.length === 1}
      enabled={enabled}
    >
      {children}
    </SwipeRowActionsInner>
  )
}

function SwipeRowActionsInner({
  leading,
  trailingActions,
  commits,
  enabled,
  children
}: {
  leading?: SwipeRowAction
  trailingActions: readonly SwipeRowAction[]
  commits: boolean
  enabled: boolean
  children: (
    guardPress: (onPress: () => void) => () => void,
    guardDragRelease: (onPress: () => void) => () => void
  ) => ReactNode
}) {
  useBackFromEdgeOnly()
  const styles = useThemedStyles(stylesSheet)
  const reducedMotion = useReduceMotion()
  const offset = useSharedValue(0)
  const start = useSharedValue(0)
  // The band stretches against the screen (read, not subscribed: it only shapes the resistance),
  // so a list's rows need no layout pass or listener of their own.
  const rowWidth = Dimensions.get('window').width
  // Which half-way line the drag is past (-1 trailing, 1 leading, 0 neither): one bump per crossing.
  const pastHalf = useSharedValue(0)
  // When the last drag ended: on the web, releasing a mouse drag also clicks the row.
  const dragEndedAt = useSharedValue(0)
  const reduced = useSharedValue(reducedMotion)
  useEffect(() => {
    reduced.value = reducedMotion
  }, [reduced, reducedMotion])
  const maxRight = leading ? ACTION_WIDTH : 0
  const maxLeft = -ACTION_WIDTH * trailingActions.length
  // From wherever the row is, at the release's speed, so a catch or a reversal never jumps.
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
  const exiting = useSharedValue(false)
  const [row] = useState(() => ({
    shut: () => {
      if (!exiting.value) {
        offset.value = settle(0)
      }
    }
  }))
  // A JS-thread closure, so the worklet hands over no object, only the call.
  const touched = useCallback(() => takeLastSwiped(row), [row])
  useEffect(() => () => forgetLastSwiped(row), [row])
  const commit = trailingActions[0]?.onPress
  const height = useSharedValue(0)
  const collapsed = useSharedValue(-1)
  // Schedule on release so filtering or recycling the row cannot cancel an accepted swipe.
  const runCommit = useCallback(
    (delay: number) => {
      if (commit) {
        setTimeout(commit, delay)
      }
      setTimeout(() => {
        collapsed.value = -1
        offset.value = 0
        exiting.value = false
      }, delay + COMMIT_RESTORE_MS)
    },
    [collapsed, commit, exiting, offset]
  )
  const halfLine = useCallback(
    (x: number) => {
      'worklet'
      if (commits && x < 0) {
        return x < -COMMIT_DISTANCE ? -1 : 0
      }
      return maxLeft < 0 && x < maxLeft / 2 ? -1 : maxRight > 0 && x > maxRight / 2 ? 1 : 0
    },
    [commits, maxLeft, maxRight]
  )
  // Horizontal only, so the list keeps scrolling under a vertical drag.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .activeOffsetX([-12, 12])
        .failOffsetY([-10, 10])
        .onBegin(() => {
          start.value = offset.value
          pastHalf.value = halfLine(offset.value)
          runOnJS(touched)()
        })
        .onUpdate((event) => {
          if (exiting.value) {
            return
          }
          const x = start.value + event.translationX
          // Past the actions the row stretches; a side with no action stays put.
          offset.value =
            x > maxRight
              ? maxRight + (maxRight > 0 ? rubberBand(x - maxRight, rowWidth) : 0)
              : x < maxLeft && !commits
                ? maxLeft - (maxLeft < 0 ? rubberBand(maxLeft - x, rowWidth) : 0)
                : x
          const side = halfLine(offset.value)
          if (side !== pastHalf.value) {
            pastHalf.value = side
            if (side !== 0) {
              runOnJS(triggerEdgeBump)()
            }
          }
        })
        .onEnd((event, success) => {
          if (exiting.value) {
            return
          }
          if (commits && !success) {
            offset.value = settle(0)
            return
          }
          // oxlint-disable-next-line react/purity -- runs when the drag ends, never during render.
          dragEndedAt.value = Date.now()
          const velocity = event.velocityX
          const flicked = Math.abs(velocity) > COMMIT_VELOCITY.row
          if (commits && start.value <= 0 && offset.value < 0) {
            if (halfLine(offset.value) < 0) {
              exiting.value = true
              const timing = {
                duration: reduced.value ? 0 : COMMIT_EXIT_MS,
                reduceMotion: ReduceMotion.Never
              }
              runOnJS(runCommit)(timing.duration * 2)
              offset.value = withTiming(-rowWidth, timing, (slidOff) => {
                if (slidOff) {
                  collapsed.value = height.value
                  collapsed.value = withTiming(0, timing)
                }
              })
            } else {
              offset.value = settle(0, velocity, flicked)
            }
            return
          }
          // One step per release: a shut row opens either way, an open one only shuts.
          const lowest = commits || start.value > 0 ? 0 : maxLeft
          const highest = start.value < 0 ? 0 : maxRight
          // A slower release goes where the row would coast to at that speed, not where it let go.
          const heading = flicked
            ? Math.sign(velocity)
            : halfLine(projectedRelease(offset.value, velocity))
          const rest = heading < 0 ? maxLeft : heading > 0 ? maxRight : 0
          offset.value = settle(Math.min(highest, Math.max(lowest, rest)), velocity, flicked)
        }),
    [
      collapsed,
      commits,
      dragEndedAt,
      enabled,
      exiting,
      halfLine,
      height,
      maxLeft,
      maxRight,
      offset,
      pastHalf,
      reduced,
      rowWidth,
      runCommit,
      settle,
      start,
      touched
    ]
  )
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }), [offset])
  // Each side stays hidden unless the row slides to uncover it, so the opposite action never shows
  // through rounded corners or a translucent frame while swiping the other way.
  const leadingStyle = useAnimatedStyle(() => ({ opacity: offset.value > 0 ? 1 : 0 }), [offset])
  const trailingStyle = useAnimatedStyle(() => ({ opacity: offset.value < 0 ? 1 : 0 }), [offset])
  // Past the actions the outermost one's colour stretches with the row, so no gap opens behind it.
  const leadingStretch = useAnimatedStyle(
    () => ({ width: Math.max(0, offset.value - maxRight) }),
    [offset, maxRight]
  )
  const trailingStretch = useAnimatedStyle(
    () => ({ width: Math.max(0, maxLeft - offset.value) }),
    [offset, maxLeft]
  )
  // The click a drag release produces belongs to the drag, not to the row.
  const guardDragRelease = useCallback(
    (onPress: () => void) => () => {
      if (Date.now() - dragEndedAt.value >= DRAG_CLICK_WINDOW_MS) {
        onPress()
      }
    },
    [dragEndedAt]
  )
  // A tap on an open row closes it rather than pressing the row.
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
  const mirror = commits && I18nManager.isRTL && I18nManager.doLeftAndRightSwapInRTL
  const left = mirror ? 'right' : 'left'
  const right = mirror ? 'left' : 'right'
  // `fromRight` counts trailing actions in from the row's right edge.
  const renderAction = (action: SwipeRowAction, fromRight: number | null) => {
    const Icon = action.icon
    return (
      <Pressable
        key={action.label}
        style={({ pressed }) => [
          styles.action,
          fromRight === null ? { [left]: 0 } : { [right]: fromRight * ACTION_WIDTH },
          { backgroundColor: action.background },
          pressed && styles.actionPressed
        ]}
        disabled={!enabled}
        onPress={() => {
          if (!exiting.value) {
            row.shut()
            action.onPress()
          }
        }}
        accessibilityRole="button"
        accessibilityLabel={action.accessibilityLabel}
      >
        <Icon size={17} color={action.foreground} strokeWidth={2.2} />
        <Text style={[styles.actionText, { color: action.foreground }]}>{action.label}</Text>
      </Pressable>
    )
  }
  const collapseStyle = useAnimatedStyle(
    () =>
      collapsed.value < 0
        ? { height: 'auto' as const, overflow: 'visible' as const }
        : { height: collapsed.value, overflow: 'hidden' as const },
    [collapsed]
  )
  return (
    <Animated.View
      style={commits ? collapseStyle : undefined}
      onLayout={
        commits
          ? (event) => {
              if (collapsed.value < 0) {
                height.value = event.nativeEvent.layout.height
              }
            }
          : undefined
      }
    >
      {leading ? (
        <Animated.View pointerEvents="box-none" style={[styles.actions, leadingStyle]}>
          <Animated.View
            style={[
              styles.stretch,
              { [left]: ACTION_WIDTH, backgroundColor: leading.background },
              leadingStretch
            ]}
          />
          {renderAction(leading, null)}
        </Animated.View>
      ) : null}
      {trailingActions.length > 0 ? (
        <Animated.View pointerEvents="box-none" style={[styles.actions, trailingStyle]}>
          <Animated.View
            style={[
              styles.stretch,
              { [right]: -maxLeft, backgroundColor: trailingActions[0].background },
              trailingStretch
            ]}
          />
          {trailingActions.map((action, index) =>
            renderAction(action, trailingActions.length - 1 - index)
          )}
        </Animated.View>
      ) : null}
      {/* pan-y keeps the page scrolling vertically over the row on the web. */}
      <GestureDetector gesture={pan} touchAction="pan-y">
        <Animated.View style={rowStyle}>{children(guardPress, guardDragRelease)}</Animated.View>
      </GestureDetector>
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  action: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: ACTION_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2
  },
  actions: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  stretch: { position: 'absolute', top: 0, bottom: 0 },
  actionPressed: { opacity: feedback.pressedOpacity },
  actionText: { fontSize: typography.metaSize, fontWeight: '600' }
}))
