import { useMemo, useRef } from 'react'
import { PanResponder, Text, View } from 'react-native'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

const SWIPE_DISTANCE = 96

/** A deliberate horizontal gesture on its own target, away from scrollable request text and answers. */
export function MobileBinarySwipe({
  leftLabel,
  rightLabel,
  disabled,
  onLeft,
  onRight
}: {
  leftLabel: string
  rightLabel: string
  disabled: boolean
  onLeft: () => void
  onRight: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const used = useRef(false)
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) =>
          !disabled &&
          !used.current &&
          Math.abs(gesture.dx) > 16 &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy) * 2,
        onPanResponderRelease: (_, gesture) => {
          if (
            disabled ||
            used.current ||
            Math.abs(gesture.dx) < SWIPE_DISTANCE ||
            Math.abs(gesture.dx) < Math.abs(gesture.dy) * 2
          ) {
            return
          }
          used.current = true
          if (gesture.dx < 0) {
            onLeft()
          } else {
            onRight()
          }
        }
      }),
    [disabled, onLeft, onRight]
  )
  return (
    <View
      testID="binary-swipe-target"
      style={styles.track}
      accessibilityLabel={t(
        'chat.swipe.accessibility',
        'Swipe left: {{left}}. Swipe right: {{right}}. Use the buttons below to choose.',
        { left: leftLabel, right: rightLabel }
      )}
      {...pan.panHandlers}
    >
      <Text style={styles.label}>
        {t('chat.swipe.left', 'Left: {{label}}', { label: leftLabel })}
      </Text>
      <Text style={styles.hint}>{t('chat.swipe.choose', 'Swipe to choose')}</Text>
      <Text style={styles.label}>
        {t('chat.swipe.right', 'Right: {{label}}', { label: rightLabel })}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  track: {
    minHeight: 52,
    marginHorizontal: spacing.md,
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  label: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  hint: { color: colors.textSecondary, fontSize: typography.metaSize }
}))
