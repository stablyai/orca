import type { LucideIcon } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Dimensions, I18nManager, Pressable } from 'react-native'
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
import { feedback, radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { triggerEdgeBump } from '../../platform/haptics/haptics'
import { COMMIT_VELOCITY, projectedRelease } from '../motion/gesture-release-motion'
import {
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
import { useTapAfterFlick } from './use-tap-after-flick'

// Measured from iOS 27's own lists: round buttons, evenly apart, on whatever the row slid off.
const ACTION_SIZE = 50
const ACTION_GAP = 10
/** The width `count` actions uncover; a release heading past half of it settles open. */
const actionsWidth = (count: number): number =>
  count === 0 ? 0 : count * (ACTION_SIZE + ACTION_GAP) + ACTION_GAP
/** The row is a full card this far into a swipe. */
const CARD_AFTER_PX = 24
// How far left a committing row is dragged before letting go runs its action.
const COMMIT_DISTANCE = 110

export { closeSwipedRow } from './swiped-row'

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
  trailingRemoves = false,
  inMenu = false,
  enabled = true,
  children
}: {
  leading?: SwipeRowAction
  trailing?: SwipeRowAction | readonly SwipeRowAction[]
  /** A left swipe past the line runs the one trailing action itself, which must remove the row; short of it, the row springs back. */
  trailingCommits?: boolean
  /** Every trailing action takes the row away: it slides off and closes up before the action runs. */
  trailingRemoves?: boolean
  /** Holding the row offers these too, so a screen reader skips the ones behind it. */
  inMenu?: boolean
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
      removes={trailingRemoves}
      inMenu={inMenu}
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
  removes,
  inMenu,
  enabled,
  children
}: {
  leading?: SwipeRowAction
  trailingActions: readonly SwipeRowAction[]
  commits: boolean
  removes: boolean
  inMenu: boolean
  enabled: boolean
  children: (
    guardPress: (onPress: () => void) => () => void,
    guardDragRelease: (onPress: () => void) => () => void
  ) => ReactNode
}) {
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
  const maxRight = actionsWidth(leading ? 1 : 0)
  const maxLeft = -actionsWidth(trailingActions.length)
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
  const runAfterExit = useCallback(
    (action: (() => void) | undefined, delay: number) => {
      if (action) {
        setTimeout(action, delay)
      }
      setTimeout(() => {
        collapsed.value = -1
        offset.value = 0
        exiting.value = false
      }, delay + COMMIT_RESTORE_MS)
    },
    [collapsed, exiting, offset]
  )
  const runCommit = useCallback(
    (delay: number) => runAfterExit(commit, delay),
    [commit, runAfterExit]
  )
  /** Slides the row off, then closes its space up; returns how long that takes. */
  const exit = useCallback(() => {
    'worklet'
    exiting.value = true
    const timing = {
      duration: reduced.value ? 0 : COMMIT_EXIT_MS,
      reduceMotion: ReduceMotion.Never
    }
    offset.value = withTiming(-rowWidth, timing, (slidOff) => {
      'worklet'
      if (slidOff) {
        collapsed.value = height.value
        collapsed.value = withTiming(0, timing)
      }
    })
    return timing.duration * 2
  }, [collapsed, exiting, height, offset, reduced, rowWidth])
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
              runOnJS(runCommit)(exit())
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
      commits,
      dragEndedAt,
      enabled,
      exit,
      exiting,
      halfLine,
      maxLeft,
      maxRight,
      offset,
      pastHalf,
      rowWidth,
      runCommit,
      settle,
      start,
      touched
    ]
  )
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  // Each side stays hidden unless the row slides to uncover it, so the opposite action never shows
  // through a see-through row.
  const leadingStyle = useAnimatedStyle(
    () => uncoveredStyle(offset.value > 0, inMenu),
    [offset, inMenu]
  )
  const trailingStyle = useAnimatedStyle(
    () => uncoveredStyle(offset.value < 0, inMenu),
    [offset, inMenu]
  )
  // A slid row is a card of its own: its corners round and it lifts off the list's surface.
  const rowStyle = useAnimatedStyle(() => {
    const card = Math.min(Math.abs(offset.value) / CARD_AFTER_PX, 1)
    return {
      transform: [{ translateX: offset.value }],
      borderRadius: radii.group * card,
      overflow: card > 0 ? ('hidden' as const) : ('visible' as const)
    }
  }, [offset])
  const cardStyle = useAnimatedStyle(
    () => ({ opacity: Math.min(Math.abs(offset.value) / CARD_AFTER_PX, 1) }),
    [offset]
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
  const renderAction = (
    action: SwipeRowAction,
    side: 'leading' | 'trailing',
    place: number,
    count: number
  ) => (
    <SwipeActionButton
      key={action.label}
      action={action}
      offset={offset}
      side={side}
      edge={side === 'leading' ? left : right}
      place={place}
      count={count}
      disabled={!enabled}
      onPress={() => {
        if (exiting.value) {
          return
        }
        if (removes && side === 'trailing') {
          runAfterExit(action.onPress, exit())
          return
        }
        row.shut()
        action.onPress()
      }}
    />
  )
  const collapseStyle = useAnimatedStyle(
    () =>
      collapsed.value < 0
        ? { height: 'auto' as const, overflow: 'visible' as const }
        : { height: collapsed.value, overflow: 'hidden' as const },
    [collapsed]
  )
  return (
    <Animated.View
      style={commits || removes ? collapseStyle : undefined}
      onLayout={
        commits || removes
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
          {renderAction(leading, 'leading', 0, 1)}
        </Animated.View>
      ) : null}
      {trailingActions.length > 0 ? (
        <Animated.View pointerEvents="box-none" style={[styles.actions, trailingStyle]}>
          {trailingActions.map((action, index) =>
            renderAction(
              action,
              'trailing',
              trailingActions.length - 1 - index,
              trailingActions.length
            )
          )}
        </Animated.View>
      ) : null}
      {/* pan-y keeps the page scrolling vertically over the row on the web. */}
      <GestureDetector gesture={pan} touchAction="pan-y">
        <Animated.View style={rowStyle}>
          {children(guardPress, guardDragRelease)}
          <Animated.View pointerEvents="none" style={[styles.card, cardStyle]} />
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  )
}

/**
 * One round button. The set spreads and grows out from the row's edge as the row makes room, and a
 * pull past it stretches the outermost one into a capsule.
 */
function SwipeActionButton({
  action,
  offset,
  side,
  edge,
  place,
  count,
  disabled,
  onPress
}: {
  action: SwipeRowAction
  offset: SharedValue<number>
  side: 'leading' | 'trailing'
  edge: 'left' | 'right'
  /** Counted in from the row's edge. */
  place: number
  count: number
  disabled: boolean
  onPress: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const Icon = action.icon
  const tap = useTapAfterFlick(onPress, disabled)
  const inward = side === 'leading' ? 1 : -1
  const full = actionsWidth(count)
  const rest = ACTION_GAP + place * (ACTION_SIZE + ACTION_GAP)
  const style = useAnimatedStyle(() => {
    const room = Math.max(0, offset.value * inward)
    const grown = Math.min(room / full, 1)
    const spare = Math.max(0, room - full)
    const middle = rest + (place > 0 ? spare : 0) + ACTION_SIZE / 2
    return {
      width: ACTION_SIZE + (place === 0 ? spare : 0),
      transform: [{ translateX: inward * (middle * grown - ACTION_SIZE / 2) }, { scale: grown }]
    }
  }, [offset, inward, full, rest, place])
  return (
    <Animated.View style={[styles.slot, { [edge]: 0 }, style]}>
      <Pressable
        style={({ pressed }) => [
          styles.action,
          { backgroundColor: action.background },
          pressed && styles.actionPressed
        ]}
        hitSlop={ACTION_GAP / 2}
        disabled={disabled}
        {...tap}
        accessibilityRole="button"
        accessibilityLabel={action.accessibilityLabel}
      >
        <Icon size={22} color={action.foreground} strokeWidth={2} />
      </Pressable>
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  actions: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  slot: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center' },
  // A row shorter than the button keeps a point clear above and below it.
  action: {
    height: ACTION_SIZE,
    maxHeight: '96%',
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  },
  actionPressed: { opacity: feedback.pressedOpacity },
  card: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.translucentFill
  }
}))
