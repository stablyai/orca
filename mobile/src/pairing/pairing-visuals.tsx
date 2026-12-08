import { useEffect } from 'react'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { Check } from 'lucide-react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { SHEET_CURVE } from '../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReducedMotionEnabled } from '../platform/accessibility/use-reduced-motion'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'

/** The reticle's squeeze on a decoded QR, before the screen turns to Connecting. */
export const SCAN_DECODE_BEAT_MS = 160
/** How long the check stays up before pairing moves on, so the success registers. */
export const PAIRING_SUCCESS_HOLD_MS = 450
const REDUCED_MOTION_MS = 150
const SHEET_EASING = Easing.bezier(...SHEET_CURVE)

export function waitForBeat(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The QR guide's four corners; they squeeze in once a code decodes, or dim under Reduce Motion. */
export function ScanReticle({ size, decoded }: { size: number; decoded: boolean }) {
  const reducedMotion = useReducedMotionEnabled() === true
  const progress = useSharedValue(0)
  useEffect(() => {
    progress.value = withTiming(decoded ? 1 : 0, {
      duration: reducedMotion ? REDUCED_MOTION_MS : SCAN_DECODE_BEAT_MS,
      easing: SHEET_EASING
    })
  }, [decoded, progress, reducedMotion])
  const frameStyle = useAnimatedStyle(
    () =>
      reducedMotion
        ? { opacity: 1 - progress.value * 0.5 }
        : { transform: [{ scale: 1 - progress.value * 0.06 }] },
    [progress, reducedMotion]
  )
  return (
    // The camera never takes the app's theme, so the guide is drawn in its own light ink.
    <View className="absolute inset-0 items-center justify-center" pointerEvents="none">
      <Animated.View style={[{ width: size, height: size }, frameStyle]}>
        <View className="absolute top-0 left-0 size-7 rounded-tl-sm border-t-[2.5px] border-l-[2.5px] border-[rgba(255,255,255,0.7)]" />
        <View className="absolute top-0 right-0 size-7 rounded-tr-sm border-t-[2.5px] border-r-[2.5px] border-[rgba(255,255,255,0.7)]" />
        <View className="absolute bottom-0 left-0 size-7 rounded-bl-sm border-b-[2.5px] border-l-[2.5px] border-[rgba(255,255,255,0.7)]" />
        <View className="absolute right-0 bottom-0 size-7 rounded-br-sm border-r-[2.5px] border-b-[2.5px] border-[rgba(255,255,255,0.7)]" />
      </Animated.View>
    </View>
  )
}

/** The spinner and its label while pairing connects; both turn to Connected, with a check, once the desktop accepts. */
export function PairingProgress({
  succeeded,
  connectingLabel
}: {
  succeeded: boolean
  connectingLabel: string
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const reducedMotion = useReducedMotionEnabled() === true
  const shown = useSharedValue(0)
  useEffect(() => {
    if (!succeeded) {
      return
    }
    shown.value = reducedMotion
      ? withTiming(1, { duration: REDUCED_MOTION_MS })
      : withSpring(1, { duration: 400, dampingRatio: 0.8 })
  }, [reducedMotion, shown, succeeded])
  const checkStyle = useAnimatedStyle(
    () => ({
      opacity: shown.value,
      transform: [{ scale: reducedMotion ? 1 : 0.5 + shown.value * 0.5 }]
    }),
    [reducedMotion, shown]
  )
  return (
    <>
      {succeeded ? (
        <Animated.View style={checkStyle}>
          <View className="size-9 items-center justify-center rounded-full bg-success">
            <Icon icon={Check} size={24} color={colors.brandForeground} />
          </View>
        </Animated.View>
      ) : (
        <Spinner />
      )}
      <Text tone="muted" className="mt-4">
        {succeeded ? t('connection.connectionHealth.connected', 'Connected') : connectingLabel}
      </Text>
    </>
  )
}

// The camera never takes the app's theme: what sits on it is light text over a dark fade.
export function CameraFootFade() {
  return (
    <View pointerEvents="none" className="absolute inset-0">
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="pair-scan-foot-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#000000" stopOpacity={0} />
            <Stop offset="1" stopColor="#000000" stopOpacity={0.6} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#pair-scan-foot-fade)" />
      </Svg>
    </View>
  )
}
