import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { cssTransition, MotionView } from '../motion/css-transition'
import { triggerSelection } from '../../platform/haptics/haptics'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { resolveTabStripScrollOffset } from './tab-strip-scroll'
import { concentricRadius, feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
export type MobileSegment<Value extends string> = {
  value: Value
  label: string
  /** A longer spoken name where the short label leans on its surroundings. */
  accessibilityLabel?: string
  leading?: ReactNode
  /** Drawn after the label, e.g. a count with its dot. */
  trailing?: ReactNode
  /** Drawn before the label, e.g. a provider logo; an empty label leaves just the icon. */
  icon?: ReactNode
}

type Props<Value extends string> = {
  segments: readonly MobileSegment<Value>[]
  /** A value outside the segments selects none, e.g. one a newer host sent. */
  selected: string | undefined
  onSelect: (value: Value) => void
  /** Prefixes each segment's testID with this, then the segment's value. */
  testIDPrefix?: string
  /** Segments share the full width instead of sizing to their labels. */
  fill?: boolean
  /** Like `fill`, but labels too long for an equal share widen their segment and the track scrolls. */
  scrollWhenCrowded?: boolean
  /** Paints the track like a sheet's grouped rows, so it stands out from the sheet. */
  onSheet?: boolean
  /** The track; its default color suits a panel-colored row. */
  style?: StyleProp<ViewStyle>
  /** Shown but not pickable, e.g. while the value it sets is locked. */
  disabled?: boolean
  /** The segments switch the content below, so screen readers hear tabs instead of radio buttons. */
  tabs?: boolean
  /** Give each segment a 44 pt target within the track, including in a clipped scroll view. */
  largeTargets?: boolean
}

/** A pick-one pill control; each segment reads as a radio button, or as a tab with `tabs`. */
export function MobileSegmentedControl<Value extends string>(props: Props<Value>) {
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const [trackWidth, setTrackWidth] = useState(0)
  const scrollRef = useRef<ScrollViewInstance>(null)
  const scrollX = useRef(0)
  // State, never a mutated Map: the React Compiler memoizes what render reads from it.
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({})
  const thumbSpan = segmentSpan(props.segments, widths, props.selected)
  const revealSelected = (): void => {
    if (!scrollRef.current || trackWidth === 0) {
      return
    }
    const span = segmentSpan(props.segments, widths, props.selected)
    if (span) {
      const x = resolveTabStripScrollOffset({
        ...span,
        viewportWidth: trackWidth,
        currentOffset: scrollX.current,
        margin: TRACK_INSET
      })
      scrollRef.current.scrollTo({ x, animated: false })
    }
  }
  const segmentValues = props.segments.map((segment) => segment.value).join('\n')

  // Not on every render: a re-render must not undo the user's own scroll.
  useEffect(revealSelected, [props.selected, trackWidth, segmentValues, widths])

  // Equal shares that fill the track while every label fits, never narrower than the 44 pt floor when largeTargets is on.
  const equalShareWidth =
    props.scrollWhenCrowded && trackWidth > 0 && props.segments.length > 0
      ? Math.floor((trackWidth - 2 * TRACK_INSET) / props.segments.length)
      : 0
  const minSegmentWidth = props.largeTargets ? Math.max(equalShareWidth, 44) : equalShareWidth
  const segmentWidth = minSegmentWidth > 0 ? { minWidth: minSegmentWidth } : undefined
  const accessibilityRole = props.tabs ? 'tablist' : 'radiogroup'
  const activeFill = props.onSheet ? styles.segmentActiveOnSheet : styles.segmentActive
  const segments = props.segments.map((segment) => {
    const active = segment.value === props.selected
    return (
      <Pressable
        key={segment.value}
        onLayout={(event) => {
          // Widths, not x: web reports only size changes, so a shifted segment's x goes stale.
          const width = event.nativeEvent.layout.width
          setWidths((known) =>
            known[segment.value] === width ? known : { ...known, [segment.value]: width }
          )
        }}
        accessibilityRole={props.tabs ? 'tab' : 'radio'}
        aria-checked={props.tabs ? undefined : active}
        accessibilityState={{
          disabled: props.disabled === true,
          ...(props.tabs ? { selected: active } : {})
        }}
        // The page drops accessibilityState.selected without emitting aria-selected; set both.
        aria-selected={props.tabs ? active : undefined}
        disabled={props.disabled}
        accessibilityLabel={segment.accessibilityLabel ?? segment.label}
        testID={props.testIDPrefix ? `${props.testIDPrefix}${segment.value}` : undefined}
        onPress={() => {
          if (!active) {
            triggerSelection()
          }
          props.onSelect(segment.value)
        }}
        // Stretches the 34 pt segment to a 44 pt touch box.
        hitSlop={props.largeTargets ? undefined : { top: 5, bottom: 5 }}
        style={({ pressed }) => [
          styles.segment,
          props.fill && !props.scrollWhenCrowded && styles.segmentFill,
          props.scrollWhenCrowded && styles.segmentCrowdable,
          segment.icon !== undefined && segment.label === '' && styles.segmentIconOnly,
          segmentWidth,
          props.largeTargets && styles.largeTarget,
          // The sliding thumb draws the selection once it knows where the segment is.
          active && !thumbSpan && activeFill,
          pressed && !active && styles.segmentPressed
        ]}
      >
        {segment.leading || segment.trailing || segment.icon ? (
          <View style={styles.segmentRow}>
            {segment.leading}
            {segment.icon ? (
              <View style={!active && styles.segmentIconInactive}>{segment.icon}</View>
            ) : null}
            {segment.label ? (
              <Text
                style={[styles.segmentText, active && styles.segmentTextActive]}
                numberOfLines={1}
              >
                {segment.label}
              </Text>
            ) : null}
            {segment.trailing}
          </View>
        ) : (
          <Text style={[styles.segmentText, active && styles.segmentTextActive]} numberOfLines={1}>
            {segment.label}
          </Text>
        )}
      </Pressable>
    )
  })
  const sheetStyle = props.onSheet && styles.segmentedOnSheet
  // Childless and out of flow, so sliding its width relays out nothing else. A transition never
  // plays on mount, so the thumb appears in place and slides only between segments.
  const thumb = thumbSpan ? (
    <MotionView
      pointerEvents="none"
      style={[
        styles.thumb,
        activeFill,
        { width: thumbSpan.tabWidth, transform: [{ translateX: thumbSpan.tabX }] },
        cssTransition(['transform', 'width'], reduceMotion ? 0 : THUMB_SLIDE_MS, EASE_OUT)
      ]}
    />
  ) : null
  if (!props.scrollWhenCrowded) {
    return (
      <View
        style={[styles.segmented, sheetStyle, props.style]}
        accessibilityRole={accessibilityRole}
      >
        {thumb}
        {segments}
      </View>
    )
  }
  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      // Fitting segments shouldn't rubber-band sideways on iOS.
      alwaysBounceHorizontal={false}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={[styles.scrollTrack, sheetStyle, props.style]}
      contentContainerStyle={styles.scrollContent}
      accessibilityRole={accessibilityRole}
      onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
      onScroll={(event) => {
        scrollX.current = event.nativeEvent.contentOffset.x
      }}
      scrollEventThrottle={16}
    >
      {thumb}
      {segments}
    </ScrollView>
  )
}

const TRACK_INSET = 3
const THUMB_SLIDE_MS = 200

/** Where the selected segment sits in the scrolled content, once every segment has a width. */
function segmentSpan(
  segments: readonly MobileSegment<string>[],
  widths: Readonly<Record<string, number>>,
  selected: string | undefined
): { tabX: number; tabWidth: number; contentWidth: number } | undefined {
  let left = TRACK_INSET
  let span: { tabX: number; tabWidth: number } | undefined
  for (const segment of segments) {
    const width = Object.hasOwn(widths, segment.value) ? widths[segment.value] : undefined
    if (width === undefined) {
      return undefined
    }
    if (segment.value === selected) {
      span = { tabX: left, tabWidth: width }
    }
    left += width
  }
  return span && { ...span, contentWidth: left + TRACK_INSET }
}

const stylesSheet = themedStyleSheet((colors) => ({
  segmented: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.bgBase,
    borderRadius: radii.control,
    padding: TRACK_INSET
  },
  // Room above and below the label, so it doesn't sit against the track's edges.
  segment: {
    minHeight: 34,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: concentricRadius(radii.control, TRACK_INSET)
  },
  segmentRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  segmentFill: { flex: 1, alignItems: 'center', paddingHorizontal: spacing.xs },
  segmentCrowdable: { flexGrow: 1, alignItems: 'center', paddingHorizontal: spacing.xs },
  largeTarget: { minHeight: 44 },
  thumb: {
    position: 'absolute',
    top: TRACK_INSET,
    bottom: TRACK_INSET,
    left: 0,
    borderRadius: concentricRadius(radii.control, TRACK_INSET)
  },
  // The inset sits on the content, so segments scroll out under the track's rounded edge.
  scrollTrack: { flexGrow: 0, backgroundColor: colors.bgBase, borderRadius: radii.control },
  scrollContent: { flexGrow: 1, alignItems: 'center', padding: TRACK_INSET },
  segmentedOnSheet: { backgroundColor: colors.sheetGroup },
  segmentActive: { backgroundColor: colors.bgRaised },
  // bgRaised is the sheet group's own color in dark; the switch's grey fill lifts off it in both themes.
  segmentActiveOnSheet: { backgroundColor: colors.translucentFill },
  segmentText: { ...type.buttonCompact, color: colors.textSecondary },
  segmentTextActive: { color: colors.textPrimary },
  segmentPressed: { opacity: feedback.pressedOpacity },
  // An icon carries no text color, so unselected ones dim to keep the selected tab obvious.
  segmentIconInactive: { opacity: 0.5 },
  // With the 5 pt hitSlop above and below, an icon-only tab stays a 44 pt touch box.
  segmentIconOnly: { minWidth: 44 }
}))
