import { Pressable, Text, View } from 'react-native'
import { ChevronLeft, X } from 'lucide-react-native'
import { pressedStyle, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { scaledType } from '../messages/mobile-native-chat-message-styles'

export function MobileNativeChatSubagentSheetHeader({
  title,
  subtitle,
  meta,
  fontScale,
  parentId,
  parentLabel,
  onClose,
  onOpen
}: {
  title: string
  subtitle?: string
  meta: string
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
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close', 'Close')}
          hitSlop={8}
          style={({ pressed }) => [styles.headerButton, pressed && pressedStyle]}
        >
          <ChevronLeft size={22} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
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
          style={({ pressed }) => [styles.headerButton, pressed && pressedStyle]}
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
      {meta ? (
        <Text style={[styles.meta, scaledType(typography.metaSize, fontScale, 4)]}>{meta}</Text>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  headerButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  headerTitles: {
    flex: 1,
    minWidth: 0
  },
  title: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600'
  },
  subtitle: {
    color: colors.textMuted
  },
  parentLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  parentText: {
    color: colors.textSecondary,
    fontSize: 13
  },
  meta: {
    paddingHorizontal: 16,
    paddingBottom: 4,
    color: colors.textMuted
  }
}))
