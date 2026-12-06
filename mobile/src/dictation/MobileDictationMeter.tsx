import { memo, useSyncExternalStore } from 'react'
import { View } from '../ui/primitives'
import { Text } from '../ui/components/Text'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { MobileDictationMeter } from '../hooks/mobile-dictation-meter'
import { useNow } from '../hooks/use-now'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { MobileDictationGrapeDots } from './MobileDictationGrapeDots'

type MeterProps = { readonly meter: MobileDictationMeter }

// Desktop's nine dots, red while the mic clips. The level moves them without a React render
// (MobileDictationGrapeDots); only a change of clipping renders here.
export const MobileDictationGrapes = memo(function MobileDictationGrapes({
  meter,
  dotSize
}: MeterProps & { dotSize: number }) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const isClipping = useSyncExternalStore(meter.subscribe, () => meter.getSnapshot().isClipping)
  return (
    <View
      className="h-6 flex-row items-center gap-0.5"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <MobileDictationGrapeDots
        meter={meter}
        dotSize={dotSize}
        color={isClipping ? colors.danger : colors.mutedForeground}
        reduceMotion={reduceMotion}
      />
    </View>
  )
})

export function useMobileDictationElapsed(meter: MobileDictationMeter): {
  now: number
  elapsedSeconds: number
} {
  const startedAt = useSyncExternalStore(meter.subscribe, () => meter.getSnapshot().startedAt)
  const now = useNow(250)
  // The hook starts the meter in an effect, so the first recording frame may still read 0.
  const elapsedSeconds = startedAt === 0 ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000))
  return { now, elapsedSeconds }
}

export function MobileDictationTimer({ elapsedSeconds }: { readonly elapsedSeconds: number }) {
  const minutes = Math.floor(elapsedSeconds / 60)
  const seconds = String(elapsedSeconds % 60).padStart(2, '0')
  return (
    <Text variant="footnote" weight="medium" tone="muted" style={TABULAR}>
      {`${minutes}:${seconds}`}
    </Text>
  )
}

// Digits keep their width, so the timer never jitters.
const TABULAR = { fontVariant: ['tabular-nums'] } as const
