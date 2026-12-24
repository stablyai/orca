import { memo, useSyncExternalStore } from 'react'
import { Text, View } from 'react-native'
import type { MobileDictationMeter } from './recording/mobile-dictation-meter'
import { useNow } from '../hooks/use-now'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { MobileDictationGrapeDots } from './MobileDictationGrapeDots'

type MeterProps = { readonly meter: MobileDictationMeter }

// Desktop's nine dots, red while the mic clips. The level moves them without a React render
// (MobileDictationGrapeDots); only a change of clipping renders here.
export const MobileDictationGrapes = memo(function MobileDictationGrapes({
  meter,
  dotSize
}: MeterProps & { dotSize: number }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const isClipping = useSyncExternalStore(meter.subscribe, () => meter.getSnapshot().isClipping)
  return (
    <View
      style={styles.grapes}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <MobileDictationGrapeDots
        meter={meter}
        dotSize={dotSize}
        color={isClipping ? colors.statusRed : colors.textSecondary}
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
  const styles = useThemedStyles(stylesSheet)
  const minutes = Math.floor(elapsedSeconds / 60)
  const seconds = String(elapsedSeconds % 60).padStart(2, '0')
  return <Text style={styles.timer}>{`${minutes}:${seconds}`}</Text>
}

const stylesSheet = themedStyleSheet((colors) => ({
  grapes: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    height: 24
  },
  timer: {
    color: colors.textSecondary,
    fontSize: typography.metaSize + 1,
    fontVariant: ['tabular-nums'],
    fontWeight: '500'
  }
}))
