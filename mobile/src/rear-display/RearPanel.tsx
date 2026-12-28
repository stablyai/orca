import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native'
import { Pin } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import Svg, { Circle } from 'react-native-svg'
import { paletteForScheme, radii, spacing, type } from '../theme/mobile-theme'

const light = paletteForScheme('light')
const radius = 135
const length = 2 * Math.PI * radius

type Dial = {
  color: string
  fraction: number | null
  label: ReactNode
  value: string
}

function DialView({ color, fraction, label, value }: Dial) {
  return (
    <View style={styles.half}>
      <Svg width="100%" height="100%" viewBox="0 0 296 298" style={StyleSheet.absoluteFill}>
        <Circle
          cx={148}
          cy={149}
          r={radius}
          fill={color}
          fillOpacity={0.045}
          stroke={light.borderSubtle}
          strokeWidth={10}
        />
        {fraction !== null && fraction > 0 && (
          <Circle
            cx={148}
            cy={149}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={10}
            strokeDasharray={[length * Math.min(fraction, 1), length]}
            strokeLinecap="round"
            transform="rotate(-90 148 149)"
          />
        )}
      </Svg>
      {label}
      <Text style={[styles.value, { color }]} maxFontSizeMultiplier={1}>
        {value}
      </Text>
    </View>
  )
}

const PinMenu = createContext<(() => void) | null>(null)

export function PinButton() {
  const open = useContext(PinMenu)
  const t = useMobileTranslation()
  if (!open) {
    return null
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('rear.pinned', 'Keep board on')}
      style={styles.pin}
      onPress={open}
      hitSlop={spacing.xxs}
    >
      <Pin size={15} color={light.accentBlue} fill={light.skillTokenSurface} />
    </Pressable>
  )
}

function PinPrompt({ keep }: { keep: () => void }) {
  const t = useMobileTranslation()
  return (
    <View style={styles.prompt}>
      <View style={styles.heading}>
        <Pin size={18} color={light.accentBlue} />
        <Text style={styles.promptTitle} maxFontSizeMultiplier={1}>
          {t('rear.pinned', 'Keep board on')}
        </Text>
      </View>
      <Text style={styles.description} maxFontSizeMultiplier={1}>
        {t(
          'rear.pinnedHint',
          'The rear stays on while locked. Tap Orca Board to reopen it after closing.'
        )}
      </Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          style={styles.button}
          onPress={() => BackHandler.exitApp()}
        >
          <Text style={styles.close} maxFontSizeMultiplier={1}>
            {t('rear.close', 'Close board')}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          style={[styles.button, styles.continue]}
          onPress={keep}
        >
          <Text style={styles.keep} maxFontSizeMultiplier={1}>
            {t('rear.keep', 'Keep on')}
          </Text>
        </Pressable>
      </View>
    </View>
  )
}

// HyperOS reports the two lenses together as a 296 × 596 cutout. The centres
// are visible in preview. Only the rings matter on hardware, so repeat all data outside.
export function RearPanel({
  isRear,
  top,
  bottom,
  children
}: {
  isRear: boolean
  top: Dial
  bottom: Dial
  children: ReactNode
}) {
  const [confirm, setConfirm] = useState(false)
  const open = useCallback(() => setConfirm(true), [])
  useEffect(() => {
    if (!isRear) {
      return
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setConfirm((current) => !current)
      return true
    })
    return () => subscription.remove()
  }, [isRear])
  useEffect(() => {
    if (!confirm) {
      return
    }
    const timeout = setTimeout(() => setConfirm(false), 12000)
    return () => clearTimeout(timeout)
  }, [confirm])
  return (
    <>
      <View
        style={styles.rail}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <DialView {...top} />
        <DialView {...bottom} />
      </View>
      <View style={styles.content}>
        {confirm && isRear ? (
          <PinPrompt keep={() => setConfirm(false)} />
        ) : (
          <PinMenu.Provider value={isRear ? open : null}>{children}</PinMenu.Provider>
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  pin: { width: 23, height: 28, alignItems: 'center', justifyContent: 'center' },
  prompt: { flex: 1, justifyContent: 'center', gap: spacing.md },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  promptTitle: { ...type.detailTitle, color: light.textPrimary },
  description: { ...type.rowSubtitle, color: light.textSecondary },
  actions: { flexDirection: 'row', gap: spacing.sm },
  button: {
    flex: 1,
    minHeight: 38,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: light.bgRaised
  },
  continue: { backgroundColor: light.accentBlue },
  keep: { ...type.sectionHeader, color: light.onAccent },
  close: { ...type.sectionHeader, color: light.answerCardDestructiveText },
  content: {
    flex: 1,
    paddingLeft: '31.4%',
    paddingRight: '4.8%',
    paddingVertical: spacing.md
  },
  rail: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '30.33%' },
  half: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
  value: { ...type.chatHeading1, fontWeight: '700', fontVariant: ['tabular-nums'] }
})
