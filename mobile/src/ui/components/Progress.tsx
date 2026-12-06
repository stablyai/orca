import { useState } from 'react'
import { Animated, StyleSheet } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { useWorkingRingRotation } from '../../components/motion/use-working-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { SPINNER_TURN_MS } from '../motion'
import { MotionSurface, Pressable, View } from '../primitives'
import { pressScaleStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'
import { Text } from './Text'

// Paper Components › Progress (UIActivityIndicatorView, UIProgressView, M3 linear progress).
// Show nothing for waits under ~200 ms–1 s, the spinner for 1–3 s, the bar for 3 s+ when progress
// is known; never swap a spinner for a bar mid-task. In a button, use Button's loading state.

// The eight spokes clockwise from the top, fading behind the leading one.
const SPOKES = [
  { d: 'M10 5V1', opacity: 1 },
  { d: 'M13.54 6.46L16.36 3.64', opacity: 0.3 },
  { d: 'M15 10H19', opacity: 0.3 },
  { d: 'M13.54 13.54L16.36 16.36', opacity: 0.35 },
  { d: 'M10 15V19', opacity: 0.45 },
  { d: 'M6.46 13.54L3.64 16.36', opacity: 0.55 },
  { d: 'M5 10H1', opacity: 0.7 },
  { d: 'M6.46 6.46L3.64 3.64', opacity: 0.85 }
] as const

export type SpinnerProps = {
  // muted on content, onPrimary inside a primary button.
  tone?: 'muted' | 'onPrimary'
  // Names what's loading ("Loading workspaces"), not "Loading…" alone; draws the 44 row.
  label?: string
}

// 20 pt, a turn every 500 ms, linear; keeps turning under Reduce Motion because it carries status.
export function Spinner({ tone = 'muted', label }: SpinnerProps) {
  const colors = useUiColors()
  const spin = useWorkingRingRotation(true, SPINNER_TURN_MS)
  const color = tone === 'onPrimary' ? colors.primaryForeground : colors.mutedForeground
  const glyph = (
    <Animated.View
      ref={spin.ref}
      style={spin.style}
      accessible={label === undefined}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
    >
      <Svg width={20} height={20} viewBox="0 0 20 20">
        {SPOKES.map((spoke) => (
          <Path
            key={spoke.d}
            d={spoke.d}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            opacity={spoke.opacity}
          />
        ))}
      </Svg>
    </Animated.View>
  )
  if (label === undefined) {
    return glyph
  }
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      className="h-11 shrink-0 flex-row items-center justify-center gap-2"
    >
      {glyph}
      <Text variant="subhead" tone="muted" numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

export type ProgressBarProps = {
  // 0 to 1.
  value: number
  label: string
  // "3 of 8", with thousands separators; never wraps.
  count?: string
  // Only when stopping is harmless.
  cancel?: { label: string; onPress: () => void }
  testID?: string
}

// Apple's 0.25 s, bounce 0 spring (motion.ts spring.quick), as page motion runs it on both sides.
const QUICK_SPRING = { spring: { duration: 250, dampingRatio: 1 } } as const
const CANCEL_HIT_SLOP = 12

export function ProgressBar({ value, label, count, cancel, testID }: ProgressBarProps) {
  const reduceMotion = useReduceMotion()
  const [trackWidth, setTrackWidth] = useState(0)
  const progress = Math.min(Math.max(value, 0), 1)
  return (
    <View className="gap-2" testID={testID}>
      <View className="flex-row items-baseline justify-between gap-3">
        <Text variant="subhead" numberOfLines={1} className="min-w-0 flex-1 basis-0">
          {label}
        </Text>
        {count !== undefined ? (
          <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink-0">
            {count}
          </Text>
        ) : null}
      </View>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}
        onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
        className="h-1 shrink-0 overflow-hidden rounded-full bg-fill"
      >
        {trackWidth > 0 ? <ProgressFill offset={(progress - 1) * trackWidth} /> : null}
      </View>
      {cancel ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={cancel.label}
          onPress={cancel.onPress}
          hitSlop={CANCEL_HIT_SLOP}
          className="self-start"
        >
          {({ pressed }) => (
            <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
              <Text variant="subhead" tone="brand">
                {cancel.label}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

// A full-width fill slid left by what's left to do, so it grows by transform; the track's rounded
// clip draws its leading end. Mounted once measured so its first width draws in place.
function ProgressFill({ offset }: { offset: number }) {
  const motion = useMotionState({ translateX: offset }, QUICK_SPRING)
  return (
    <MotionView ref={motion.ref} style={[StyleSheet.absoluteFill, motion.style]}>
      <View className="h-1 rounded-full bg-brand" />
    </MotionView>
  )
}
