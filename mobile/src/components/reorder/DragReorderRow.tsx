import { useMemo, type ReactNode } from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { GripVertical } from 'lucide-react-native'
import Animated, {
  Easing,
  interpolateColor,
  runOnJS,
  useAnimatedStyle,
  useAnimatedReaction,
  useSharedValue,
  withSpring,
  withTiming,
  type DerivedValue,
  type SharedValue
} from 'react-native-reanimated'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { ArrivalFade } from '../motion/ArrivalFade'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerEdgeBump, triggerMediumImpact } from '../../platform/haptics/haptics'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import {
  type DragReorderLayout,
  orderedKeysFromDragReorderPositions,
  type DragReorderPositions
} from './drag-reorder-positions'
// Critically damped: Reanimated 4's default mass of 4 made the old damping/stiffness pair wobble.
const ROW_SPRING = { dampingRatio: 1, duration: 250 } as const
const LONG_PRESS_ACTIVATION_MS = 200
// Must be >= 10pt so iOS RNGH cancels its long-press timer before failing on vertical scrolls.
const DRAG_FAIL_OFFSET_Y = 10
// Under a native scroller's own slop, so the list under a grip never starts scrolling first.
const GRIP_START_OFFSET_Y = 3
const LIFT_MS = 150

// Built per call: a module-level easing would run before a test's Reanimated mock can serve it.
function liftTo(value: 0 | 1) {
  'worklet'
  return withTiming(value, { duration: LIFT_MS, easing: Easing.out(Easing.cubic) })
}

export type DragSharedState = {
  layout: DerivedValue<DragReorderLayout & { measurementKey: string; ready: boolean }>
  initialPositions: SharedValue<DragReorderPositions>
  positions: SharedValue<DragReorderPositions>
  activeKey: SharedValue<string | null>
  activeTop: SharedValue<number>
  dragStartTop: SharedValue<number>
  dragStartScrollY: SharedValue<number>
  dragTranslationY: SharedValue<number>
  dragPointerAbsY: SharedValue<number>
}

export function DragReorderRow({
  rowKey,
  rowHeight,
  ready,
  measurementKey,
  movable,
  disabled,
  presentation,
  liftFromRow = false,
  separatorInset = spacing.md,
  fixedKeys,
  onMeasure,
  shared,
  scrollOffsetY,
  updateDragPosition,
  onDragActiveChange,
  onCommit,
  onAccessibilityMove,
  renderContent
}: {
  rowKey: string
  rowHeight?: number
  ready: boolean
  measurementKey: string
  movable: boolean
  disabled: boolean
  presentation: 'settings' | 'plain'
  liftFromRow?: boolean
  /** Where a settings row's hairline starts: at its text. */
  separatorInset?: number
  /** Rows that hold their slots; no hairline touches them. */
  fixedKeys: readonly string[]
  onMeasure: (key: string, height: number) => void
  shared: DragSharedState
  scrollOffsetY: SharedValue<number>
  updateDragPosition: (key: string) => void
  onDragActiveChange: (active: boolean) => void
  onCommit: (orderedKeys: string[], movedId: string, dragged: boolean) => void
  onAccessibilityMove: (key: string, delta: number) => void
  renderContent: (handle: ReactNode) => ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const {
    layout,
    initialPositions,
    positions,
    activeKey,
    activeTop,
    dragStartTop,
    dragStartScrollY,
    dragTranslationY,
    dragPointerAbsY
  } = shared
  // Read on the JS thread: capturing the live `colors` in a worklet would freeze it.
  const activeBackground = colors.bgRaised
  // Settings rows rest on their ListGroup's surface.
  // A divider shows the sheet it stands on, so the rows either side read as two groups.
  const restingBackground = fixedKeys.includes(rowKey) ? 'transparent' : colors.sheetGroup
  // Reduce Motion: no lift scale, and neighbours step into place instead of sliding.
  const reduceMotion = useReduceMotion()

  // 0 rests, 1 is picked up: the lift eases in and out instead of snapping.
  const lift = useSharedValue(0)
  const panEnabled = ready && movable && !disabled
  // Lifting from the whole row puts the one gesture there; the grip then only shows and moves by actions.
  // Only the plain row carries the row gesture; a settings row keeps it on the grip.
  const rowLifts = liftFromRow && movable && presentation === 'plain'
  const pan = useMemo(() => {
    const gesture = Gesture.Pan().enabled(panEnabled).shouldCancelWhenOutside(false)
    // A grip is only for dragging, so it follows the finger at once; a row must first tell a drag from a scroll.
    return (
      rowLifts
        ? gesture
            .activateAfterLongPress(LONG_PRESS_ACTIVATION_MS)
            .failOffsetY([-DRAG_FAIL_OFFSET_Y, DRAG_FAIL_OFFSET_Y])
        : gesture.activeOffsetY([-GRIP_START_OFFSET_Y, GRIP_START_OFFSET_Y])
    )
      .onStart((event) => {
        initialPositions.value = { ...positions.value }
        dragStartTop.value = layout.value.tops[rowKey] ?? 0
        dragStartScrollY.value = scrollOffsetY.value
        dragTranslationY.value = 0
        dragPointerAbsY.value = event.absoluteY
        activeTop.value = dragStartTop.value
        activeKey.value = rowKey
        runOnJS(onDragActiveChange)(true)
        runOnJS(triggerMediumImpact)()
      })
      .onUpdate((event) => {
        if (activeKey.value !== rowKey) {
          return
        }
        dragTranslationY.value = event.translationY
        dragPointerAbsY.value = event.absoluteY
        updateDragPosition(rowKey)
      })
      .onFinalize((_event, success) => {
        if (activeKey.value !== rowKey) {
          return
        }
        activeKey.value = null
        if (success) {
          const orderedKeys = orderedKeysFromDragReorderPositions(positions.value)
          runOnJS(triggerEdgeBump)()
          runOnJS(onCommit)(orderedKeys, rowKey, true)
        } else {
          positions.value = initialPositions.value
        }
        runOnJS(onDragActiveChange)(false)
      })
  }, [
    panEnabled,
    rowLifts,
    initialPositions,
    positions,
    dragStartTop,
    layout,
    rowKey,
    dragStartScrollY,
    scrollOffsetY,
    dragTranslationY,
    dragPointerAbsY,
    activeTop,
    activeKey,
    onDragActiveChange,
    updateDragPosition,
    onCommit
  ])

  const rowTop = useSharedValue(0)
  useAnimatedReaction(
    () => ({
      placed: ready && layout.value.ready && layout.value.measurementKey === measurementKey,
      measurementKey: layout.value.measurementKey,
      active: activeKey.value === rowKey,
      top: activeKey.value === rowKey ? activeTop.value : (layout.value.tops[rowKey] ?? 0)
    }),
    (current, previous) => {
      if (current.active !== (previous?.active ?? false)) {
        lift.value = liftTo(current.active ? 1 : 0)
      }
      const placement =
        !current.placed || !previous?.placed || current.measurementKey !== previous.measurementKey
      if (placement || current.active || reduceMotion) {
        rowTop.value = current.top
      } else if (previous && (current.top !== previous.top || previous.active)) {
        rowTop.value = withSpring(current.top, ROW_SPRING)
      }
    },
    [ready, layout, measurementKey, activeKey, rowKey, activeTop, rowTop, reduceMotion, lift]
  )
  // Rows sit at the top and move by transform, so a drag never lays the list out per frame.
  const rowStyle = useAnimatedStyle(() => {
    const placed = ready && layout.value.ready && layout.value.measurementKey === measurementKey
    const active = activeKey.value === rowKey
    const raised = presentation === 'settings' ? lift.value : 0
    const y = !placed ? 0 : active ? activeTop.value : rowTop.value
    return {
      position: placed ? ('absolute' as const) : ('relative' as const),
      top: 0,
      // Stay above neighbours while the lift eases off.
      zIndex: active || lift.value > 0 ? 2 : 0,
      elevation: 4 * raised,
      shadowOpacity: 0.3 * raised,
      backgroundColor:
        presentation === 'settings'
          ? interpolateColor(lift.value, [0, 1], [restingBackground, activeBackground])
          : undefined,
      transform: [{ translateY: y }, { scale: reduceMotion ? 1 : 1 + 0.02 * raised }]
    }
  }, [
    reduceMotion,
    layout,
    activeKey,
    activeTop,
    rowKey,
    ready,
    measurementKey,
    presentation,
    rowTop,
    lift,
    activeBackground,
    restingBackground
  ])
  // The last slot's row draws no hairline: the group's edge ends it. The layout's ordered keys
  // name it in one read, so a drag costs each row O(1).
  const separatorStyle = useAnimatedStyle(() => {
    if (presentation === 'plain') {
      return {}
    }
    const { keys } = layout.value
    const besideFixed =
      fixedKeys.length > 0 &&
      (fixedKeys.includes(rowKey) || fixedKeys.includes(keys[keys.indexOf(rowKey) + 1] ?? ''))
    return { opacity: besideFixed || keys.at(-1) === rowKey ? 0 : 1 }
  }, [layout, rowKey, presentation, fixedKeys])

  // The rows beside a divider round off as the ends of their groups, whichever rows a drag leaves there.
  const groupEndStyle = useAnimatedStyle(() => {
    if (fixedKeys.length === 0 || fixedKeys.includes(rowKey)) {
      return {}
    }
    const { keys } = layout.value
    const at = keys.indexOf(rowKey)
    const top = at > 0 && fixedKeys.includes(keys[at - 1] ?? '') ? radii.group : 0
    const bottom =
      at === keys.length - 1 || fixedKeys.includes(keys[at + 1] ?? '') ? radii.group : 0
    return {
      borderTopLeftRadius: top,
      borderTopRightRadius: top,
      borderBottomLeftRadius: bottom,
      borderBottomRightRadius: bottom
    }
  }, [layout, rowKey, fixedKeys])

  const seamStyle = useAnimatedStyle(() => {
    const { keys } = layout.value
    const next = keys[keys.indexOf(rowKey) + 1]
    return { opacity: next === undefined || fixedKeys.includes(next) ? 0 : 1 }
  }, [layout, rowKey, fixedKeys])

  const grip = (
    <Animated.View
      style={[styles.handle, presentation === 'plain' && styles.queueHandle]}
      accessible
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={t('components.dragReorderRow.dragToReorder', 'Drag to reorder')}
      accessibilityHint={t(
        'components.dragReorderRow.reorderHint',
        'Use the move up and move down actions to reorder without dragging'
      )}
      accessibilityActions={[
        { name: 'moveUp', label: t('components.dragReorderRow.moveUp', 'Move up') },
        { name: 'moveDown', label: t('components.dragReorderRow.moveDown', 'Move down') }
      ]}
      onAccessibilityAction={(event) => {
        if (disabled) {
          return
        }
        if (event.nativeEvent.actionName === 'moveUp') {
          onAccessibilityMove(rowKey, -1)
        } else if (event.nativeEvent.actionName === 'moveDown') {
          onAccessibilityMove(rowKey, 1)
        }
      }}
      hitSlop={{
        top: 8,
        bottom: 8,
        left: 8,
        right: presentation === 'plain' ? 24 : 8
      }}
    >
      <ArrivalFade animate={presentation === 'settings'}>
        <GripVertical size={18} color={colors.textMuted} />
      </ArrivalFade>
    </Animated.View>
  )
  const handle = !movable ? null : rowLifts ? (
    grip
  ) : (
    <GestureDetector gesture={pan}>{grip}</GestureDetector>
  )
  const plainContent = rowLifts ? (
    <GestureDetector gesture={pan} touchAction="pan-y">
      <View collapsable={false}>{renderContent(handle)}</View>
    </GestureDetector>
  ) : (
    renderContent(handle)
  )
  return (
    <Animated.View
      onLayout={(event) => onMeasure(rowKey, event.nativeEvent.layout.height)}
      style={[
        styles.row,
        presentation === 'plain' && { flexDirection: 'column', alignItems: 'stretch' },
        { height: rowHeight },
        rowStyle,
        groupEndStyle
      ]}
    >
      {presentation === 'plain' ? (
        plainContent
      ) : (
        <>
          {fixedKeys.length > 0 && !fixedKeys.includes(rowKey) ? (
            <Animated.View style={[styles.seam, seamStyle]} />
          ) : null}
          <View style={styles.rowContent}>{renderContent(handle)}</View>
          {handle}
          <Animated.View style={[styles.rowSeparator, { left: separatorInset }, separatorStyle]} />
        </>
      )}
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 8
  },
  // Rows land on fractions of a pixel, and with a divider in the list nothing white is behind them.
  seam: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: -1,
    height: 2,
    backgroundColor: colors.sheetGroup
  },
  rowContent: {
    flex: 1
  },
  handle: {
    alignSelf: 'stretch',
    justifyContent: 'center',
    paddingHorizontal: spacing.md
  },
  queueHandle: {
    paddingHorizontal: spacing.xs
  },
  // On the page a border: it drops a sub-pixel box inside a moving row's layer. In the app a box: iOS
  // draws no border on a view without a height of its own.
  rowSeparator: {
    position: 'absolute',
    bottom: 0,
    right: spacing.lg,
    ...(Platform.OS === 'web'
      ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator }
      : { height: StyleSheet.hairlineWidth, backgroundColor: colors.separator })
  }
}))
