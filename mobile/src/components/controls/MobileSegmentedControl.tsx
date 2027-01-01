import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { glassSurface } from '../glass/glass-surface'
import { LensBar } from '../glass/LensBar'
import { lensBarStylesSheet } from '../glass/lens-bar-shared'
import { cssTransition, MotionView } from '../motion/css-transition'
import { triggerSelection } from '../../platform/haptics/haptics'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { resolveTabStripScrollOffset } from './tab-strip-scroll'
import { feedback, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useCappedType } from '../../theme/use-capped-type'
export type MobileSegment<Value extends string> = {
  value: Value
  label: string
  /** A longer spoken name where the short label leans on its surroundings. */
  accessibilityLabel?: string
  leading?: ReactNode
  /** Drawn after the label, e.g. a count with its dot. */
  trailing?: ReactNode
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
  /** Spoken name for the radio group or tab list when no visible heading names it. */
  accessibilityLabel?: string
}

/** A pick-one pill control; each segment reads as a radio button, or as a tab with `tabs`. */
export function MobileSegmentedControl<Value extends string>(props: Props<Value>) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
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
  // Labels too long for the track scroll in it, and a drag there has to move them, not a lens.
  const crowded =
    props.scrollWhenCrowded === true &&
    trackWidth > 0 &&
    contentWidth(props.segments, widths) > trackWidth + 1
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
  const activeFill = { backgroundColor: styles.segmentActive.backgroundColor }
  const segments = props.segments.map((segment) => {
    const active = segment.value === props.selected
    const select = (): void => {
      if (!active) {
        triggerSelection()
      }
      props.onSelect(segment.value)
    }
    return (
      <Pressable
        key={segment.value}
        onLayout={(event) => {
          // Widths, not x: web reports only size changes, so a shifted segment's x goes stale.
          const width = event.nativeEvent.layout.width
          // Zero is a covered screen; taking it would slide the thumb again as the screen returns.
          setWidths((known) =>
            width === 0 || known[segment.value] === width
              ? known
              : { ...known, [segment.value]: width }
          )
        }}
        accessibilityRole={props.tabs ? 'tab' : 'radio'}
        aria-checked={props.tabs ? undefined : active}
        accessibilityState={{
          disabled: props.disabled === true,
          ...(props.tabs ? { selected: active } : { checked: active })
        }}
        // The page drops accessibilityState.selected without emitting aria-selected; set both.
        aria-selected={props.tabs ? active : undefined}
        disabled={props.disabled}
        accessibilityLabel={segment.accessibilityLabel ?? segment.label}
        testID={props.testIDPrefix ? `${props.testIDPrefix}${segment.value}` : undefined}
        onPress={select}
        onKeyDown={
          Platform.OS === 'web' && !props.disabled
            ? (event) => {
                const key = event.nativeEvent.key
                if ((key === ' ' || key === 'Spacebar') && event.target === event.currentTarget) {
                  event.preventDefault()
                  select()
                }
              }
            : undefined
        }
        // Stretches the 34 pt segment to a 44 pt touch box.
        hitSlop={props.largeTargets ? undefined : { top: 5, bottom: 5 }}
        style={({ pressed }) => [
          styles.segment,
          props.fill && !props.scrollWhenCrowded && styles.segmentFill,
          props.scrollWhenCrowded && styles.segmentCrowdable,
          segmentWidth,
          props.largeTargets && styles.largeTarget,
          // The sliding thumb draws the selection once it knows where the segment is.
          active && !thumbSpan && crowded && activeFill,
          pressed && !active && styles.segmentPressed
        ]}
      >
        <SegmentFace segment={segment} />
      </Pressable>
    )
  })
  if (!crowded) {
    return (
      <LensBar
        style={[styles.segmented, props.style]}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={props.accessibilityLabel}
        count={props.segments.length}
        itemWidths={props.segments.map((segment) => widths[segment.value] ?? 0)}
        selected={props.segments.findIndex((segment) => segment.value === props.selected)}
        onPick={(index) => {
          const segment = props.segments[index]
          if (segment) {
            triggerSelection()
            props.onSelect(segment.value)
          }
        }}
        onLayout={
          props.scrollWhenCrowded
            ? (event) => setTrackWidth(event.nativeEvent.layout.width)
            : undefined
        }
        padding={TRACK_INSET}
        disabled={props.disabled}
        litDark="#3e3e41"
        ground={props.onSheet ? colors.sheetSurface : undefined}
      >
        {({ inLens, zoom }) =>
          inLens
            ? props.segments.map((segment) => (
                <View
                  key={segment.value}
                  style={[
                    styles.segment,
                    props.fill && !props.scrollWhenCrowded && styles.segmentFill,
                    props.scrollWhenCrowded && styles.segmentCrowdable,
                    segmentWidth,
                    props.largeTargets && styles.largeTarget
                  ]}
                >
                  <SegmentFace segment={segment} zoom={zoom} />
                </View>
              ))
            : segments
        }
      </LensBar>
    )
  }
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
  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      // Fitting segments shouldn't rubber-band sideways on iOS.
      alwaysBounceHorizontal={false}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={[styles.scrollTrack, props.style]}
      contentContainerStyle={styles.scrollContent}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={props.accessibilityLabel}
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

const SEGMENT_TYPE = { fontSize: 15, lineHeight: 20, fontWeight: '500' } as const

function SegmentFace({ segment, zoom = 1 }: { segment: MobileSegment<string>; zoom?: number }) {
  const styles = useThemedStyles(stylesSheet)
  const size = useCappedType(SEGMENT_TYPE, LABEL_MAX_TEXT_SCALE)
  const label = (
    <Text
      style={[
        size,
        styles.segmentText,
        zoom !== 1 && { fontSize: size.fontSize * zoom, lineHeight: size.lineHeight * zoom }
      ]}
      numberOfLines={1}
    >
      {segment.label}
    </Text>
  )
  return segment.leading || segment.trailing ? (
    <View style={styles.segmentRow}>
      {segment.leading}
      {label}
      {segment.trailing}
    </View>
  ) : (
    label
  )
}

const TRACK_INSET = 4
const THUMB_SLIDE_MS = 200
/** Segments share the width, so a longer label could only be cut. */
const LABEL_MAX_TEXT_SCALE = 1.2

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

/** The width every segment and the track's insets need; 0 until each is measured. */
function contentWidth(
  segments: readonly MobileSegment<string>[],
  widths: Readonly<Record<string, number>>
): number {
  const last = segments.at(-1)
  return (last && segmentSpan(segments, widths, last.value)?.contentWidth) ?? 0
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  segmented: {
    flexDirection: 'row',
    alignItems: 'center',
    ...glassSurface('track', scheme, { backgroundColor: colors.translucentFill }),
    borderRadius: radii.pill,
    padding: TRACK_INSET
  },
  // Room above and below the label, so it doesn't sit against the track's edges.
  segment: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill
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
    borderRadius: radii.pill
  },
  // The inset sits on the content, so segments scroll out under the track's rounded edge.
  scrollTrack: {
    flexGrow: 0,
    ...glassSurface('track', scheme, { backgroundColor: colors.translucentFill }),
    borderRadius: radii.pill
  },
  scrollContent: { flexGrow: 1, alignItems: 'center', padding: TRACK_INSET },
  segmentActive: lensBarStylesSheet.resolve(scheme).pill,
  // Every label in full ink, as Apple's are; the pill alone says which is picked.
  segmentText: { color: colors.textPrimary },
  segmentPressed: { opacity: feedback.pressedOpacity }
}))
