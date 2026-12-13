import { ChevronRight, Star } from 'lucide-react-native'
import { Pressable, Text, type PressableProps } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { toggleBotFavorite, useIsBotFavorite, type MobileBotFavorite } from './mobile-bot-favorites'

// VoiceOver reads the whole row as one button, including its star and fold controls.
export function useBotRowActions(
  title: string,
  row: MobileBotFavorite | undefined,
  fold?: { label: string; run: () => void; expanded: boolean }
) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const selected = useIsBotFavorite(row)
  const label = selected
    ? t('bots.favorites.remove', 'Remove {{name}} from favorites', { name: title })
    : t('bots.favorites.add', 'Add {{name}} to favorites', { name: title })
  const toggle = () => row && toggleBotFavorite(row)
  const accessibility: PressableProps = {
    accessibilityActions: [
      ...(fold ? [{ name: 'rowAction', label: fold.label }] : []),
      ...(row ? [{ name: 'favorite', label }] : [])
    ],
    onAccessibilityAction: ({ nativeEvent }) => {
      if (nativeEvent.actionName === 'rowAction') {
        fold?.run()
      }
      if (nativeEvent.actionName === 'favorite') {
        toggle()
      }
    },
    accessibilityState: fold ? { expanded: fold.expanded } : undefined
  }
  const star = row ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.star, pressed && pressedStyle]}
      onPress={(event) => {
        event.stopPropagation()
        toggle()
      }}
    >
      <Star
        size={17}
        color={selected ? colors.accentBlue : colors.textMuted}
        fill={selected ? colors.accentBlue : 'none'}
      />
    </Pressable>
  ) : null
  return { accessibility, star, selected }
}

export function MobileBotFavoritesNotice({
  total,
  onPress
}: {
  total: number
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.notice, pressed && pressedStyle]}
    >
      <Text style={styles.text}>
        {t('bots.favorites.attention', 'Needs you · {{total}} hidden', { total })}
      </Text>
      <ChevronRight size={16} color={colors.textSecondary} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  star: {
    width: 44,
    height: 44,
    marginVertical: -12,
    marginRight: -spacing.md,
    alignItems: 'center',
    justifyContent: 'center'
  },
  notice: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  text: { ...type.footnote, flex: 1, color: colors.textSecondary }
}))
