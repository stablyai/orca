import { StyleSheet, Text, View } from 'react-native'
import { AlertCircle, ArrowLeftRight } from 'lucide-react-native'
import { LoadingSpinner } from '../../../components/feedback/LoadingSpinner'
import { spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { nativeChatCompactionLabel } from './notices/native-chat-notice-copy'
import type { NativeChatNoticeLook } from '../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'

/** A quiet line across the transcript with a label in the middle; a compaction's runs or fails. */
export function MobileNativeChatDivider({
  label,
  state,
  Icon
}: {
  label: string
  state?: 'running' | 'failed'
  /** A still icon before the label. */
  Icon?: typeof AlertCircle
}): React.JSX.Element {
  const mobileNativeChatDividerStyles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const colors = useMobileColors()
  const failed = state === 'failed'
  const rule = [mobileNativeChatDividerStyles.rule, failed && { backgroundColor: colors.statusRed }]
  return (
    <View
      style={mobileNativeChatDividerStyles.divider}
      accessibilityRole="text"
      accessibilityLabel={label}
      accessibilityLiveRegion={state === 'running' ? 'polite' : undefined}
    >
      <View style={rule} />
      {state === 'running' ? <LoadingSpinner size={12} color={colors.textMuted} /> : null}
      {failed ? <AlertCircle size={12} color={colors.statusRed} strokeWidth={2} /> : null}
      {Icon && !failed ? <Icon size={12} color={colors.textMuted} strokeWidth={2} /> : null}
      <Text
        style={[
          mobileNativeChatDividerStyles.dividerLabel,
          failed && { color: colors.statusRed },
          (failed || Icon) && { flexShrink: 1, textAlign: 'center' }
        ]}
      >
        {label}
      </Text>
      <View style={rule} />
    </View>
  )
}

/** A finished compaction with the sizes its provider reported, or the one that failed and why. */
export function MobileNativeChatCompactionDivider({
  look,
  failureText
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'compaction' }>
  failureText: string
}): React.JSX.Element {
  const t = useMobileTranslation()
  return look.failure ? (
    <MobileNativeChatDivider label={failureText} state="failed" />
  ) : (
    <MobileNativeChatDivider label={nativeChatCompactionLabel(look, t)} />
  )
}

/** Where Orca moved a limited chat to another saved account. */
export function MobileNativeChatAutomaticSwitchDivider({
  look
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'automatic-switch' }>
}): React.JSX.Element {
  const t = useMobileTranslation()
  const label =
    look.from === undefined
      ? t('chat.notice.automaticSwitchMoved', 'Moved to {{account}}', { account: look.to })
      : t(
          'chat.notice.automaticSwitchOnwardMoved',
          "{{from}} isn't signed in. Switched to {{to}}",
          { from: look.from, to: look.to }
        )
  return <MobileNativeChatDivider label={label} Icon={ArrowLeftRight} />
}

export const mobileNativeChatDividerStylesSheet = themedStyleSheet((colors) => ({
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm
  },
  rule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  dividerLabel: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  }
}))
