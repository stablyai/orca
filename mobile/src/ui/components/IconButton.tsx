import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { Platform, Pressable, StyleSheet, View } from 'react-native'
import { cssTransition, MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon, type IconTone } from '../icons/Icon'
import { duration, ease } from '../motion/motion-tokens'
import { pressScaleDimStyle } from '../motion/press-motion'
import { hitTarget, radius } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'

export type IconButtonVariant = 'plain' | 'tonal' | 'filled'

// Android's 48 dp target around the 44 circle.
const ANDROID_HIT_SLOP = Platform.OS === 'android' ? 2 : undefined
const BADGE_SIZE = 6
const BADGE_INSET = 8

const sheet = uiStyleSheet(({ colors }) => ({
  circle: {
    width: hitTarget,
    height: hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.full
  },
  layer: { ...StyleSheet.absoluteFill, borderRadius: radius.full },
  plain: {},
  tonal: { backgroundColor: colors.fill },
  filled: { backgroundColor: colors.primary },
  pressed: { backgroundColor: colors.fillPressed },
  selected: { backgroundColor: colors.brandSubtle },
  selectedPressed: { backgroundColor: colors.brandSubtlePressed },
  disabledFilled: { backgroundColor: colors.fill },
  badge: {
    position: 'absolute',
    top: BADGE_INSET,
    right: BADGE_INSET,
    width: BADGE_SIZE,
    height: BADGE_SIZE,
    borderRadius: radius.full,
    backgroundColor: colors.danger,
    boxShadow: `0px 0px 0px 2px ${colors.background}`
  }
}))

export type IconButtonProps = {
  icon: IconSvgObject
  // Read by screen readers; the button has no visible text.
  label: string
  onPress: () => void
  variant?: IconButtonVariant
  // Set for toggles (Pin); leave undefined for plain actions.
  selected?: boolean
  disabled?: boolean
  badge?: boolean
}

// RN's native aria-* has no aria-pressed, so native reports a toggle as selected.
function toggleA11y(selected: boolean | undefined) {
  if (selected === undefined) {
    return null
  }
  return Platform.OS === 'web' ? { 'aria-pressed': selected } : { 'aria-selected': selected }
}

// Only opacity animates, so the press crossfades the resting fill into the pressed one.
function fadeStyle(visible: boolean, pressed: boolean) {
  return {
    opacity: visible ? 1 : 0,
    ...cssTransition(['opacity'], pressed ? duration.instant : duration.fast, ease.out)
  }
}

export function IconButton({
  icon,
  label,
  onPress,
  variant = 'plain',
  selected,
  disabled = false,
  badge = false
}: IconButtonProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  const isSelected = selected === true
  // Filled presses like Button; plain, tonal and selected fill in instead.
  const filled = variant === 'filled' && !isSelected
  const iconTone: IconTone = disabled
    ? 'disabled'
    : isSelected
      ? 'brandText'
      : filled
        ? 'primaryForeground'
        : 'default'
  const resting = disabled
    ? variant === 'filled'
      ? styles.disabledFilled
      : styles[variant]
    : isSelected
      ? styles.selected
      : styles[variant]
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={ANDROID_HIT_SLOP}
      role="button"
      aria-label={label}
      {...toggleA11y(selected)}
      style={styles.circle}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.circle,
            filled && !disabled ? [resting, pressScaleDimStyle(pressed, reduceMotion)] : null
          ]}
        >
          {filled && !disabled ? null : (
            <>
              <MotionView
                style={[styles.layer, resting, fadeStyle(!pressed || isSelected, pressed)]}
              />
              <MotionView
                style={[
                  styles.layer,
                  isSelected ? styles.selectedPressed : styles.pressed,
                  fadeStyle(pressed, pressed)
                ]}
              />
            </>
          )}
          {/* A View is positioned on the page, so the icon paints above the absolute fill layers. */}
          <View>
            <Icon icon={icon} size={24} tone={iconTone} />
          </View>
          {badge ? <View style={styles.badge} /> : null}
        </MotionView>
      )}
    </Pressable>
  )
}
