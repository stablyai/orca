import { Pressable, Text, View } from 'react-native'
import { CircleHelp, ShieldQuestion } from 'lucide-react-native'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

export type MobileNativeChatSubagentSheetBannerProps = {
  /** The shown child's open prompt, which the sheet shows read-only and answers only in the parent. */
  waitingPrompt: { kind: 'permission' | 'question' } | null
  childLabel: string
  /** Closes the sheet so the parent's prompt controls are visible. */
  onShowParent: () => void
}

export function MobileNativeChatSubagentSheetBanner({
  waitingPrompt,
  childLabel,
  onShowParent
}: MobileNativeChatSubagentSheetBannerProps): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  if (!waitingPrompt) {
    return null
  }
  const isPermission = waitingPrompt.kind === 'permission'
  const message = isPermission
    ? t('chat.subagentGroup.waitingPermission', '{{name}} is waiting for your approval', {
        name: childLabel
      })
    : t('chat.subagentGroup.waitingQuestion', '{{name}} has a question for you', {
        name: childLabel
      })
  const actionLabel = t('chat.subagentGroup.answerInChat', 'Answer in chat')
  const Icon = isPermission ? ShieldQuestion : CircleHelp
  return (
    <View style={styles.banner}>
      <Icon size={16} color={colors.agentQuestionText} strokeWidth={2.1} />
      <Text style={styles.message} numberOfLines={1}>
        {message}
      </Text>
      <Pressable
        onPress={onShowParent}
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        style={({ pressed }) => [styles.action, pressed && pressedStyle]}
      >
        <Text style={styles.actionText}>{actionLabel}</Text>
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
    paddingVertical: spacing.xs,
    backgroundColor: colors.agentQuestionTint,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  message: {
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary,
    fontSize: typography.bodySize
  },
  action: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md
  },
  actionText: {
    color: colors.agentQuestionText,
    fontSize: typography.bodySize,
    fontWeight: '600'
  }
}))
