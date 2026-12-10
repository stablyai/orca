import { Pressable, Text } from 'react-native'
import { Link2 } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { mobileBotBodyLocationLabel, type MobileBotMemberRowFacts } from './host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'
import { mobileBotTreeInset } from './mobile-bot-tree-depth'

export function MobileBotMemberRow({
  facts,
  depth,
  disabled,
  onPress,
  onLongPress
}: {
  facts: MobileBotMemberRowFacts
  depth: number
  disabled: boolean
  onPress: () => void
  onLongPress?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const linkLabel = t('bots.groups.linkLabel', 'Link to {{name}} · {{location}}', {
    name: facts.name,
    location: mobileBotBodyLocationLabel(facts.body.location, t)
  })
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={linkLabel}
      style={({ pressed }) => [
        styles.row,
        { paddingLeft: mobileBotTreeInset(depth) + 16 + spacing.sm },
        pressed && styles.pressed
      ]}
    >
      <MobileBotAvatar avatar={facts.avatar} size={24} />
      <Link2 size={12} color={colors.textMuted} />
      <Text numberOfLines={1} style={styles.name}>
        {facts.name}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingRight: spacing.lg
  },
  name: { ...type.rowTitle, flex: 1, color: colors.textSecondary },
  pressed: { backgroundColor: colors.translucentFill }
}))
