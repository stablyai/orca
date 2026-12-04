import { Pressable, Text } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { MobileBotMemberRowFacts } from './host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'
import { mobileBotTreeInset } from './mobile-bot-tree-depth'

export function MobileBotMemberRow({
  facts,
  depth,
  disabled,
  onPress
}: {
  facts: MobileBotMemberRowFacts
  depth: number
  disabled: boolean
  onPress: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={
        facts.chatSessionId
          ? t('bots.members.openHomeChat', 'Open {{name}}’s Home Chat', { name: facts.name })
          : t('bots.members.openHome', 'Open {{name}}', { name: facts.name })
      }
      style={({ pressed }) => [
        styles.row,
        { paddingLeft: mobileBotTreeInset(depth) + 16 + spacing.sm },
        pressed && styles.pressed
      ]}
    >
      <MobileBotAvatar avatar={facts.avatar} size={24} />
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
  name: { ...type.rowTitle, flex: 1, color: colors.textPrimary },
  pressed: { backgroundColor: colors.translucentFill }
}))
