import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ScrollViewInstance, StyleProp, ViewStyle } from 'react-native'
import { cssTransition } from '../motion/css-transition'
import { triggerSelection } from '../../platform/haptics/haptics'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { resolveTabStripScrollOffset } from './tab-strip-scroll'
import { Text } from '../../ui/components/Text'
import { ease } from '../../ui/motion'
import { cn, MotionSurface, Pressable, ScrollView, View } from '../../ui/primitives'
import { pressFeedbackStyle } from './press-feedback'
export type MobileSegment<Value extends string> = {
  value: Value
  label: string
  /** A longer spoken name where the short label leans on its surroundings. */
  accessibilityLabel?: string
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
  /** Kept for callers; Paper's translucent fill track reads on sheets and pages alike. */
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

/** A pick-one control drawn as Paper's SegmentedControl; each segment reads as a radio button, or as a tab with `tabs`. */
export function MobileSegmentedControl<Value extends string>(props: Props<Value>) {
  const reduceMotion = useReduceMotion()
  const [trackWidth, setTrackWidth] = useState(0)
  const scrollRef = useRef<ScrollViewInstance>(null)
  const scrollX = useRef(0)
  // State, never a mutated Map: the React Compiler memoizes what render reads from it.
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({})
  const [pressedValue, setPressedValue] = useState<string | null>(null)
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
  const segments = props.segments.map((segment) => {
    const active = segment.value === props.selected
    const pressed = pressedValue === segment.value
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
        onPressIn={() => setPressedValue(segment.value)}
        onPressOut={() => setPressedValue(null)}
        // Stretches the 28 pt segment to a 44 pt touch box.
        hitSlop={props.largeTargets ? undefined : { top: 8, bottom: 8 }}
        style={segmentWidth}
        className={cn(
          'justify-center',
          props.largeTargets ? 'min-h-11' : 'h-7',
          props.fill && !props.scrollWhenCrowded
            ? 'min-w-0 flex-1 basis-0 items-center px-2'
            : props.scrollWhenCrowded
              ? 'grow items-center px-2'
              : 'px-3',
          // The sliding thumb draws the selection once it knows where the segment is.
          active && !thumbSpan && 'rounded-[8px] bg-card shadow-menu'
        )}
      >
        <MotionSurface
          className="flex-row items-center justify-center gap-1"
          style={pressFeedbackStyle('button', pressed && !active, { reduceMotion })}
        >
          <Text
            variant="subhead"
            weight={active ? 'semibold' : 'regular'}
            tone={props.disabled ? 'faint' : 'foreground'}
            numberOfLines={1}
          >
            {segment.label}
          </Text>
          {segment.trailing}
        </MotionSurface>
      </Pressable>
    )
  })
  // Childless and out of flow, so sliding its width relays out nothing else. A transition never
  // plays on mount, so the thumb appears in place and slides only between segments.
  const thumb = thumbSpan ? (
    <MotionSurface
      pointerEvents="none"
      className="absolute top-0.5 bottom-0.5 left-0 rounded-[8px] bg-card shadow-menu"
      style={{
        width: thumbSpan.tabWidth,
        transform: [{ translateX: thumbSpan.tabX }],
        ...cssTransition(['transform', 'width'], reduceMotion ? 0 : THUMB_SLIDE_MS, ease.out)
      }}
    />
  ) : null
  if (!props.scrollWhenCrowded) {
    return (
      <View
        className="flex-row items-center rounded-md bg-fill p-0.5"
        style={props.style}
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
      // The inset sits on the content, so segments scroll out under the track's rounded edge.
      className="grow-0 rounded-md bg-fill"
      style={props.style}
      contentContainerClassName="grow items-center p-0.5"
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

const TRACK_INSET = 2
// Paper slides the indicator on spring.quick (0.25 s, no bounce); width can't spring, so both ease over its 250 ms.
const THUMB_SLIDE_MS = 250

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
