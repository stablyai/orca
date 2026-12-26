import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { cssTransition, MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { haptics } from '../motion/haptics'
import { reducedCrossfade, spring } from '../motion/motion-tokens'
import { controlHeight, hitTarget, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text } from './Text'

const INSET = space[0.5]
// Inner corner of the md track, drawn 8 in Paper (md − inset).
const SELECTED_RADIUS = radius.md - INSET
// Segments are drawn 32 tall but laid out 44 tall, so every platform gets the full target
// (the page has no hitSlop, and native slop stops at the track's edge).
const TOUCH_PAD = (hitTarget - controlHeight.compact) / 2
const SURFACE_INSET = TOUCH_PAD + INSET

export type Segment<T extends string> = {
  value: T
  label: string
  disabled?: boolean
}

export type SegmentedControlProps<T extends string> = {
  /** 2–5 short, one-noun labels; longer ones clip. */
  segments: readonly Segment<T>[]
  selected: T
  onSelect: (value: T) => void
}

/** Equal-width, text-only choice of one, 32 tall; the selection slides on spring.quick. */
export function SegmentedControl<T extends string>({
  segments,
  selected,
  onSelect
}: SegmentedControlProps<T>): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  const [trackWidth, setTrackWidth] = useState(0)
  const index = segments.findIndex((segment) => segment.value === selected)
  const segmentWidth = (trackWidth - INSET * 2) / segments.length
  // Until the track is measured, and under Reduce Motion, each segment crossfades its own surface.
  const slides = trackWidth > 0 && !reduceMotion
  return (
    <View
      accessibilityRole="radiogroup"
      style={styles.control}
      onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
    >
      <View style={styles.track} />
      {slides && index !== -1 ? (
        // Keyed by width so a resize lands in place instead of sliding.
        <SelectionIndicator key={trackWidth} offset={index * segmentWidth} width={segmentWidth} />
      ) : null}
      {segments.map((segment) => {
        const isSelected = segment.value === selected
        const disabled = segment.disabled === true
        return (
          <Pressable
            key={segment.value}
            onPress={() => {
              if (!isSelected) {
                haptics.discreteStep()
                onSelect(segment.value)
              }
            }}
            disabled={disabled}
            accessibilityRole="radio"
            aria-checked={isSelected}
            style={styles.segment}
          >
            {slides ? null : (
              <MotionView
                style={[
                  styles.selected,
                  styles.segmentSurface,
                  { opacity: isSelected ? 1 : 0 },
                  CROSSFADE
                ]}
              />
            )}
            <Text
              variant="subhead"
              weight={isSelected ? 'semibold' : undefined}
              tone={disabled ? 'faintForeground' : 'foreground'}
              numberOfLines={1}
            >
              {segment.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

// Mounted once the track is measured, so its first position never slides in from 0.
function SelectionIndicator({ offset, width }: { offset: number; width: number }) {
  const styles = useUiStyles(sheet)
  const motion = useMotionState({ translateX: offset }, { spring: spring.quick })
  return (
    <MotionView
      ref={motion.ref}
      style={[styles.selected, styles.indicator, { width }, motion.style]}
    />
  )
}

const CROSSFADE = cssTransition(['opacity'], reducedCrossfade.duration, reducedCrossfade.curve)

const sheet = uiStyleSheet(({ colors, elevation }) => ({
  control: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    height: hitTarget,
    marginVertical: -TOUCH_PAD,
    paddingHorizontal: INSET
  },
  track: {
    position: 'absolute',
    top: TOUCH_PAD,
    bottom: TOUCH_PAD,
    left: 0,
    right: 0,
    borderRadius: radius.md,
    backgroundColor: colors.fill
  },
  segment: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space[2]
  },
  selected: {
    borderRadius: SELECTED_RADIUS,
    backgroundColor: colors.card,
    ...elevation.menu
  },
  indicator: {
    position: 'absolute',
    top: SURFACE_INSET,
    bottom: SURFACE_INSET,
    left: INSET
  },
  segmentSurface: {
    position: 'absolute',
    top: SURFACE_INSET,
    bottom: SURFACE_INSET,
    left: 0,
    right: 0
  }
}))
