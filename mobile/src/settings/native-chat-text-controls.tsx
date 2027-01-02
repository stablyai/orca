import type { ReactNode } from 'react'
import { Pressable, Text, View, type TextStyle } from 'react-native'
import { MobileSlider } from '../components/controls/MobileSlider'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  defaultNativeChatTextSettings,
  NATIVE_CHAT_TEXT_SIZE_MAX,
  NATIVE_CHAT_TEXT_SIZE_MIN,
  type NativeChatLineSpacing
} from '../session/native-chat/preferences/native-chat-text-settings'
import { feedback, pressedStyle, spacing } from '../theme/mobile-theme'
import { triggerSelection } from '../platform/haptics/haptics'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

export function nativeChatLineSpacingSegments(
  t: Translate
): { value: NativeChatLineSpacing; label: string }[] {
  return [
    { value: 'compact', label: t('settings.nativeChatText.spacingCompact', 'Compact') },
    { value: 'default', label: t('settings.nativeChatText.spacingDefault', 'Default') },
    { value: 'relaxed', label: t('settings.nativeChatText.spacingRelaxed', 'Relaxed') }
  ]
}

export function nativeChatTextSizeLabel(size: number, t: Translate): string {
  return size === defaultNativeChatTextSettings().size
    ? t('settings.nativeChatText.sizeDefault', 'Default')
    : t('settings.nativeChatText.sizePoints', '{{size}} pt', { size })
}

/** A row whose control sits under its title, for controls too wide to share the line. */
export function StackedRow({
  title,
  value,
  children
}: {
  title: string
  value?: string
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.stacked}>
      <View style={styles.stackedHeader}>
        <Text style={styles.stackedTitle}>{title}</Text>
        {value !== undefined ? <Text style={styles.stackedValue}>{value}</Text> : null}
      </View>
      {children}
    </View>
  )
}

/** The size slider between a small and a large "A", each a button for one step. */
export function NativeChatTextSizeSlider({
  size,
  onValueChange,
  onSlidingComplete
}: {
  size: number
  onValueChange: (size: number) => void
  onSlidingComplete?: (size: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const step = (by: 1 | -1) => {
    triggerSelection()
    onValueChange(size + by)
    onSlidingComplete?.(size + by)
  }
  return (
    <View style={styles.sliderLine}>
      <SizeStep
        label={t('settings.nativeChatText.smaller', 'Smaller text')}
        glyph={styles.smallA}
        disabled={size <= NATIVE_CHAT_TEXT_SIZE_MIN}
        onPress={() => step(-1)}
      />
      <View style={styles.slider}>
        <MobileSlider
          value={size}
          min={NATIVE_CHAT_TEXT_SIZE_MIN}
          max={NATIVE_CHAT_TEXT_SIZE_MAX}
          onValueChange={onValueChange}
          onSlidingComplete={onSlidingComplete}
          accessibilityLabel={t('settings.nativeChatText.size', 'Text size')}
          accessibilityValueText={t('settings.nativeChatText.sizeSpoken', '{{size}} points', {
            size
          })}
          testID="chat-text-size"
        />
      </View>
      <SizeStep
        label={t('settings.nativeChatText.larger', 'Larger text')}
        glyph={styles.largeA}
        disabled={size >= NATIVE_CHAT_TEXT_SIZE_MAX}
        onPress={() => step(1)}
      />
    </View>
  )
}

function SizeStep({
  label,
  glyph,
  disabled,
  onPress
}: {
  label: string
  glyph: TextStyle
  disabled: boolean
  onPress: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.step,
        disabled && styles.stepDisabled,
        pressed && pressedStyle
      ]}
    >
      <Text style={glyph}>A</Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  stacked: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.xs
  },
  stackedHeader: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md
  },
  stackedTitle: { fontSize: 15, color: colors.textPrimary },
  stackedValue: { fontSize: 15, color: colors.textSecondary },
  sliderLine: { flexDirection: 'row', alignItems: 'center' },
  step: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  stepDisabled: { opacity: feedback.disabledOpacity },
  slider: { flex: 1 },
  smallA: { fontSize: 13, color: colors.textSecondary },
  largeA: { fontSize: 20, color: colors.textSecondary }
}))
