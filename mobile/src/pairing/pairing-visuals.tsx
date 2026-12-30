import { useEffect } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { Check } from 'lucide-react-native'
import { ArrivalFade } from '../components/motion/ArrivalFade'
import { SHEET_CURVE } from '../components/motion/sheet-motion-values'
import { useShownAfter } from '../components/motion/use-shown-after'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { pairScanStylesSheet } from '../pair-scan-styles'
import { radii, spacing, type, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** The reticle's squeeze on a decoded QR, before the screen turns to Connecting. */
export const SCAN_DECODE_BEAT_MS = 160
/** How long the check stays up before pairing moves on, so the success registers. */
export const PAIRING_SUCCESS_HOLD_MS = 450
const REDUCED_MOTION_MS = 150
const WAIT_SAID_AFTER_MS = 4_000
const LONG_WAIT_SAID_AFTER_MS = 10_000
const SHEET_EASING = Easing.bezier(...SHEET_CURVE)

export function waitForBeat(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The QR guide's four corners; they squeeze in once a code decodes, or dim under Reduce Motion. */
export function ScanReticle({ size, decoded }: { size: number; decoded: boolean }) {
  const scanStyles = useThemedStyles(pairScanStylesSheet)
  const reducedMotion = useReduceMotion()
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
    <View style={scanStyles.reticle} pointerEvents="none">
      <Animated.View style={[scanStyles.reticleFrame, { width: size, height: size }, frameStyle]}>
        <View style={[scanStyles.corner, scanStyles.cornerTL]} />
        <View style={[scanStyles.corner, scanStyles.cornerTR]} />
        <View style={[scanStyles.corner, scanStyles.cornerBL]} />
        <View style={[scanStyles.corner, scanStyles.cornerBR]} />
      </Animated.View>
    </View>
  )
}

/** The spinner while pairing connects, with what it waits for once that takes long; then a check and what is done. */
export function PairingProgress({
  succeeded,
  doneLabel,
  ink
}: {
  succeeded: boolean
  /** "Connected" unless something else was finished. */
  doneLabel?: string
  /** The text and spinner over the camera, which has no theme. */
  ink?: string
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reducedMotion = useReduceMotion()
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
  const waiting = useShownAfter(!succeeded, WAIT_SAID_AFTER_MS)
  const waitingLong = useShownAfter(!succeeded, LONG_WAIT_SAID_AFTER_MS)
  const wait = waitingLong
    ? t('app.pairing.stillTrying', 'Still trying. Keep Orca open on your computer.')
    : waiting
      ? t('app.pairing.looking', 'Looking for your computer…')
      : null
  return (
    <View style={styles.progress}>
      {succeeded ? (
        <Animated.View style={[styles.check, checkStyle]}>
          <Check size={22} color={colors.bgBase} strokeWidth={3} />
        </Animated.View>
      ) : (
        <ActivityIndicator size="large" color={ink ?? colors.textSecondary} />
      )}
      <Text style={[styles.label, ink ? { color: ink } : null]} accessibilityLiveRegion="polite">
        {succeeded
          ? (doneLabel ?? t('connection.connectionHealth.connected', 'Connected'))
          : t('app.pairScan.connecting', 'Connecting…')}
      </Text>
      {/* Room for the line is always there, so nothing moves when it appears. */}
      <View style={styles.waitSlot} accessibilityLiveRegion="polite">
        {wait ? (
          <ArrivalFade key={wait} animate>
            <Text style={[styles.wait, ink ? { color: ink } : null]}>{wait}</Text>
          </ArrivalFade>
        ) : null}
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  progress: { alignItems: 'center', paddingHorizontal: spacing.lg },
  label: { fontSize: typography.bodySize, color: colors.textSecondary, marginTop: spacing.lg },
  waitSlot: { minHeight: 40, marginTop: spacing.xs },
  wait: { ...type.footnote, color: colors.textMuted, textAlign: 'center' },
  check: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.statusGreen
  }
}))
