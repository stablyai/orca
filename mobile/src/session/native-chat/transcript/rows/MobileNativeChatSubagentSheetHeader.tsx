import { Pressable, Text, View } from 'react-native'
import { ChevronLeft, X } from 'lucide-react-native'
import { pressedStyle, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { scaledType } from '../messages/mobile-native-chat-message-styles'

export function MobileNativeChatSubagentSheetHeader({
  title,
  subtitle,
  fontScale,
  parentId,
  parentLabel,
  onClose,
  onOpen
}: {
  title: string
  subtitle?: string
  fontScale: number
  parentId: string | null
  parentLabel: string | undefined
  onClose: () => void
  onOpen: (agentId: string | null) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const parentName = parentLabel ?? t('chat.subagentGroup.unnamed', 'Subagent')
  return (
    <>
      <View style={styles.header}>
        <View style={styles.headerTitles}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text
              style={[styles.subtitle, scaledType(typography.metaSize, fontScale, 4)]}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close', 'Close')}
          hitSlop={8}
          style={({ pressed }) => [styles.closeButton, pressed && pressedStyle]}
        >
          <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      </View>
      {parentId ? (
        <Pressable
          testID="subagent-parent"
          accessibilityRole="button"
          accessibilityLabel={t('chat.subagentGroup.backToParent', 'Back to {{name}}', {
            name: parentName
          })}
          onPress={() => onOpen(parentId)}
          style={({ pressed }) => [styles.parentLink, pressed && pressedStyle]}
        >
          <ChevronLeft size={16} color={colors.textSecondary} strokeWidth={2.2} />
          <Text style={styles.parentText} numberOfLines={1}>
            {parentName}
          </Text>
        </Pressable>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
    paddingVertical: spacing.xsm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  headerTitles: {
    flex: 1,
    minWidth: 0
  },
  title: {
    ...type.navTitle,
    color: colors.textPrimary
  },
  subtitle: {
    color: colors.textMuted
  },
  parentLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  parentText: {
    ...type.footnote,
    color: colors.textSecondary
  }
}))
