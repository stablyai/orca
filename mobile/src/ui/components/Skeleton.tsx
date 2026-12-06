import { useEffect, useState, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { View } from '../primitives'

// Paper Components › Skeleton (Geist Skeleton, Primer SkeletonBox). Rows with the real two-line
// ListRow's anatomy and 66 height, so nothing shifts when content arrives. Static by default
// (Carbon); an optional pulse that never runs under Reduce Motion.

export type SkeletonListProps = {
  rows?: number
  // Opacity 0.3 ↔ 1 over 3000 ms, ease-in-out.
  pulse?: boolean
  // What is loading ("Loading agents"), read once for the whole group.
  accessibilityLabel?: string
}

// One leg of the 3000 ms pulse.
const PULSE_LEG_MS = 1500
const PULSE_LOW = 0.3
// CSS ease-in-out, as the board names it.
const EASE_IN_OUT = [0.42, 0, 0.58, 1] as const

export function SkeletonList({ rows = 3, pulse = false, accessibilityLabel }: SkeletonListProps) {
  const reduceMotion = useReduceMotion()
  const body = Array.from({ length: rows }, (_, index) => (
    <SkeletonRow key={index} separator={index < rows - 1} />
  ))
  return (
    <View
      accessible={accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
    >
      {pulse && !reduceMotion ? <Pulse>{body}</Pulse> : body}
    </View>
  )
}

function Pulse({ children }: { children: ReactNode }) {
  const [low, setLow] = useState(false)
  useEffect(() => {
    const timer = setInterval(() => setLow((value) => !value), PULSE_LEG_MS)
    return () => clearInterval(timer)
  }, [])
  const motion = useMotionState(
    { opacity: low ? PULSE_LOW : 1 },
    { duration: PULSE_LEG_MS, curve: EASE_IN_OUT }
  )
  return (
    <MotionView ref={motion.ref} style={motion.style}>
      {children}
    </MotionView>
  )
}

export function SkeletonRow({ separator = false }: { separator?: boolean }) {
  return (
    <View className="flex-row items-start gap-3 px-4 py-3">
      <View className="size-10 shrink-0 rounded-md bg-fill" />
      <View className="flex-1 basis-0">
        <View className="h-5.5 shrink-0 justify-center">
          <View className="h-3 w-[60%] rounded-sm bg-fill" />
        </View>
        <View className="h-5 shrink-0 justify-center">
          <View className="h-2.5 w-[40%] rounded-sm bg-fill" />
        </View>
      </View>
      {separator ? (
        <View
          pointerEvents="none"
          // Inset to where the text starts: 16 + 40 + 12.
          className="absolute right-0 bottom-0 left-17 bg-separator"
          style={{ height: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </View>
  )
}
