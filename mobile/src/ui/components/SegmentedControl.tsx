import { useState } from 'react'
import { StyleSheet } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { triggerSelection } from '../../platform/haptics/haptics'
import { cn, Pressable, View } from '../primitives'
import { Text } from './Text'

// Paper Components › SegmentedControl (UISegmentedControl, Radix SegmentedControl). One size, 32
// tall with a 44 hit area; text only, 2–5 equal segments; the card thumb slides with spring.quick.

export type Segment<Value extends string> = {
  value: Value
  label: string
  accessibilityLabel?: string
  // Stays in place with a faint label; never removed.
  disabled?: boolean
  testID?: string
}

export type SegmentedControlProps<Value extends string> = {
  segments: readonly Segment<Value>[]
  selected: Value
  onSelect: (value: Value) => void
  // The segments switch the content below: screen readers hear tabs instead of radio buttons.
  tabs?: boolean
  className?: string
}

// Apple's 0.25 s, bounce 0 spring (motion.ts spring.quick) in the form page motion runs on both
// native and the page.
const QUICK_SPRING = { spring: { duration: 250, dampingRatio: 1 } } as const
const TRACK_PADDING = 2
// The 32 track grows to a 44 touch box.
const HIT_SLOP = { top: 6, bottom: 6 }

export function SegmentedControl<Value extends string>({
  segments,
  selected,
  onSelect,
  tabs = false,
  className
}: SegmentedControlProps<Value>) {
  const [trackWidth, setTrackWidth] = useState(0)
  const index = segments.findIndex((segment) => segment.value === selected)
  const segmentWidth =
    trackWidth > 0 && segments.length > 0 ? (trackWidth - 2 * TRACK_PADDING) / segments.length : 0
  // Until the track is measured the selected segment draws its own thumb, so nothing slides in.
  const thumbPlaced = segmentWidth > 0 && index !== -1
  return (
    <View
      accessibilityRole={tabs ? 'tablist' : 'radiogroup'}
      onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
      className={cn('h-8 shrink-0 flex-row rounded-md bg-fill p-0.5', className)}
    >
      {thumbPlaced ? <SegmentThumb x={index * segmentWidth} width={segmentWidth} /> : null}
      {segments.map((segment) => {
        const active = segment.value === selected
        const disabled = segment.disabled === true
        return (
          <Pressable
            key={segment.value}
            accessibilityRole={tabs ? 'tab' : 'radio'}
            accessibilityLabel={segment.accessibilityLabel ?? segment.label}
            accessibilityState={{ disabled, ...(tabs ? { selected: active } : {}) }}
            aria-checked={tabs ? undefined : active}
            // The page drops accessibilityState.selected without emitting aria-selected.
            aria-selected={tabs ? active : undefined}
            disabled={disabled}
            hitSlop={HIT_SLOP}
            testID={segment.testID}
            onPress={() => {
              if (!active) {
                triggerSelection()
                onSelect(segment.value)
              }
            }}
            className={cn(
              'min-w-0 flex-1 basis-0 items-center justify-center overflow-hidden px-2',
              active && !thumbPlaced && 'rounded-[8px] bg-card shadow-menu'
            )}
          >
            <Text
              variant="subhead"
              weight={active ? 'semibold' : 'regular'}
              tone={disabled ? 'faint' : 'foreground'}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {segment.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

// Mounted once the track is measured, so its first position draws in place and only later moves slide.
function SegmentThumb({ x, width }: { x: number; width: number }) {
  const motion = useMotionState({ translateX: x }, QUICK_SPRING)
  return (
    <View pointerEvents="none" className="absolute top-0.5 bottom-0.5 left-0.5" style={{ width }}>
      <MotionView ref={motion.ref} style={[StyleSheet.absoluteFill, motion.style]}>
        <View className="flex-1 rounded-[8px] bg-card shadow-menu" />
      </MotionView>
    </View>
  )
}
