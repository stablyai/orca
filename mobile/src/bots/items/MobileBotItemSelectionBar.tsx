import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { X } from 'lucide-react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useFadePresence } from '../../components/motion/use-fade-presence'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** The floating bar while rows are checked: "N selected · Move to · ×". At 0 it fades out on the last count. */
export function MobileBotItemSelectionBar({
  count: selected,
  onMove,
  onClear
}: {
  count: number
  onMove: () => void
  onClear: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { mounted, visible, motion } = useFadePresence(selected > 0)
  const [count, setCount] = useState(selected)
  if (selected > 0 && selected !== count) {
    setCount(selected)
  }
  if (!mounted) {
    return null
  }
  return (
    <MotionView
      ref={motion.ref}
      style={[styles.bar, motion.style]}
      pointerEvents={visible ? 'auto' : 'none'}
    >
      <Text style={styles.barCount}>
        {t('bots.items.selected', '{{count}} selected', { count })}
      </Text>
      <Pressable
        onPress={onMove}
        accessibilityRole="button"
        style={({ pressed }) => [styles.barMove, pressed && styles.pressed]}
      >
        <Text style={styles.barMoveText}>{t('bots.items.pill.moveTo', 'Move to')}</Text>
      </Pressable>
      <Pressable
        onPress={onClear}
        accessibilityRole="button"
        accessibilityLabel={t('bots.items.pill.clear', 'Clear selection')}
        hitSlop={8}
        style={({ pressed }) => [styles.barClear, pressed && styles.pressed]}
      >
        <X size={16} color={colors.textSecondary} strokeWidth={2.2} />
      </Pressable>
    </MotionView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    paddingVertical: spacing.sm,
    borderRadius: radii.floating,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  barCount: { flex: 1, fontSize: typography.bodySize, color: colors.textPrimary },
  barMove: {
    paddingHorizontal: spacing.md,
    minHeight: 32,
    justifyContent: 'center',
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  barMoveText: { fontSize: typography.bodySize, fontWeight: '600', color: colors.bgBase },
  barClear: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: feedback.pressedOpacity }
}))
