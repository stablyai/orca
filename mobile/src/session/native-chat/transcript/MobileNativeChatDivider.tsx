import { StyleSheet, Text, View } from 'react-native'
import { AlertCircle } from '../../../components/icons/app-icons'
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
  state
}: {
  label: string
  state?: 'running' | 'failed'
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
      <Text
        style={[
          mobileNativeChatDividerStyles.dividerLabel,
          failed && { color: colors.statusRed, flexShrink: 1, textAlign: 'center' }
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
