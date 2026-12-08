// A share link's copy action: the copy icon alone, named for screen readers.
import { Pressable } from 'react-native'
import { Copy } from '../../components/icons/app-icons'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export function MobileShareLinkCopyButton(props: { onPress: () => void }) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('bots.share.copyLink', 'Copy link')}
      hitSlop={8}
      style={({ pressed }) => [{ padding: spacing.xs }, pressed && pressedStyle]}
      onPress={props.onPress}
    >
      <Copy size={17} color={colors.textSecondary} />
    </Pressable>
  )
}
