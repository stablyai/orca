import { memo, useEffect, useSyncExternalStore } from 'react'
import { Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue
} from 'react-native-reanimated'
import { DICTATION_GRAPES } from '../../../src/shared/speech/dictation/dictation-audio-meter'
import type { MobileDictationMeter } from '../hooks/mobile-dictation-meter'
import { useNow } from '../hooks/use-now'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

type MeterProps = { readonly meter: MobileDictationMeter }
type Grape = (typeof DICTATION_GRAPES)[number]

// Desktop's nine dots, red while the mic clips. The level moves them through a shared value, so
// the 20 meter readings a second never re-render React; only a change of clipping does.
export const MobileDictationGrapes = memo(function MobileDictationGrapes({
  meter,
  dotSize
}: MeterProps & { dotSize: number }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const isClipping = useSyncExternalStore(meter.subscribe, () => meter.getSnapshot().isClipping)
  const energy = useSharedValue(0)
  useEffect(() => {
    // Reduce Motion holds the level at rest; clipping still tints.
    if (reduceMotion) {
      energy.value = 0
      return undefined
    }
    const follow = () => {
      energy.value = meter.getSnapshot().level
    }
    follow()
    return meter.subscribe(follow)
  }, [energy, meter, reduceMotion])
  const color = isClipping ? colors.statusRed : colors.textSecondary
  return (
    <View
      style={styles.grapes}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {/* A fixed list whose rest sizes all differ, so each size names its dot. */}
      {DICTATION_GRAPES.map((grape) => (
        <MeterGrape
          key={grape.base}
          grape={grape}
          energy={energy}
          dotSize={dotSize}
          color={color}
        />
      ))}
    </View>
  )
})

function MeterGrape({
  grape,
  energy,
  dotSize,
  color
}: {
  grape: Grape
  energy: SharedValue<number>
  dotSize: number
  color: string
}) {
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const motion = useAnimatedStyle(
    () => ({
      transform: [
        { translateY: energy.value * grape.lift * 2.5 },
        { scale: grape.base + energy.value * grape.response * 1.15 }
      ]
    }),
    [energy, grape]
  )
  return (
    <Animated.View
      style={[
        {
          width: dotSize,
          height: dotSize,
          borderRadius: dotSize / 2,
          backgroundColor: color,
          opacity: 0.85
        },
        motion
      ]}
    />
  )
}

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
