import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { Animated, Platform, Pressable } from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import { MotionView } from '../../components/motion/css-transition'
import { useWorkingRingRotation } from '../../components/motion/use-working-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon, type IconTone } from '../icons/Icon'
import { pressScaleDimStyle } from '../motion/press-motion'
import { controlHeight, hitTarget, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiColors, useUiStyles } from '../theme/ui-theme'
import { Text, type TextTone } from './Text'

export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'destructive'
export type ButtonSize = 'sm' | 'md' | 'lg'

const TONES = {
  primary: { text: 'primaryForeground', icon: 'primaryForeground' },
  secondary: { text: 'foreground', icon: 'default' },
  tertiary: { text: 'brandText', icon: 'brandText' },
  destructive: { text: 'dangerText', icon: 'destructive' }
} as const satisfies Record<ButtonVariant, { text: TextTone; icon: IconTone }>

const DISABLED_TONES = { text: 'faintForeground', icon: 'disabled' } as const

// sm draws 32 inside a 44 target; padding, not hitSlop, because the page ignores hitSlop.
const SM_TARGET_INSET = (hitTarget - controlHeight.compact) / 2
// Android's 48 dp target around the 44 ones.
const ANDROID_HIT_SLOP = Platform.OS === 'android' ? 2 : undefined
// Paper's spinner turn (Progress board), linear.
const SPINNER_TURN_MS = 500

const sheet = uiStyleSheet(({ colors }) => ({
  // md and sm hug their label unless the parent stretches them; lg always fills the width.
  target: { maxWidth: '100%' },
  smTarget: { paddingVertical: SM_TARGET_INSET, marginVertical: -SM_TARGET_INSET },
  lgTarget: { alignSelf: 'stretch' },
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[2],
    borderRadius: radius.full
  },
  // minHeight so Dynamic Type can grow the capsule.
  sm: { minHeight: controlHeight.compact, paddingHorizontal: space[3] },
  md: { minHeight: controlHeight.default, paddingHorizontal: space[4] },
  lg: { minHeight: controlHeight.prominent, paddingHorizontal: space[4] },
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.fill },
  tertiary: {},
  destructive: { backgroundColor: colors.dangerSubtle },
  disabled: { backgroundColor: colors.fill },
  label: { flexShrink: 1 }
}))

export type ButtonProps = {
  label: string
  onPress: () => void
  variant: ButtonVariant
  size?: ButtonSize
  icon?: IconSvgObject
  disabled?: boolean
  // The caller swaps the label to its "-ing…" form; the spinner takes the icon's place.
  loading?: boolean
}

export function Button({
  label,
  onPress,
  variant,
  size = 'md',
  icon,
  disabled = false,
  loading = false
}: ButtonProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const tones = disabled ? DISABLED_TONES : TONES[variant]
  // Ghost stays ghost when disabled; the filled variants go to fill.
  const surface = disabled && variant !== 'tertiary' ? styles.disabled : styles[variant]
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      hitSlop={size === 'lg' ? undefined : ANDROID_HIT_SLOP}
      role="button"
      aria-busy={loading}
      style={[
        styles.target,
        size === 'sm' ? styles.smTarget : size === 'lg' ? styles.lgTarget : null
      ]}
    >
      {({ pressed }) => (
        <MotionView
          style={[styles.capsule, styles[size], surface, pressScaleDimStyle(pressed, reduceMotion)]}
        >
          {loading ? (
            <ButtonSpinner color={colors[tones.text]} />
          ) : icon ? (
            <Icon icon={icon} size={20} tone={tones.icon} />
          ) : null}
          <Text
            variant={size === 'sm' ? 'subhead' : 'body'}
            weight="semibold"
            tone={tones.text}
            numberOfLines={1}
            style={styles.label}
          >
            {label}
          </Text>
        </MotionView>
      )}
    </Pressable>
  )
}

// Paper's Button board draws a quarter arc over a 25% track; it keeps spinning under Reduce Motion.
function ButtonSpinner({ color }: { color: string }): React.JSX.Element {
  const ring = useWorkingRingRotation(true, SPINNER_TURN_MS)
  return (
    <Animated.View ref={ring.ref} style={ring.style}>
      <Svg width={20} height={20} viewBox="0 0 20 20" fill="none">
        <Circle cx={10} cy={10} r={7.5} stroke={color} strokeOpacity={0.25} strokeWidth={2} />
        <Path
          d="M10 2.5A7.5 7.5 0 0 1 17.5 10"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
        />
      </Svg>
    </Animated.View>
  )
}
