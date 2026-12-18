import { Pressable, StyleSheet, Text, View } from 'react-native'
import {
  ANTIGRAVITY_VERIFICATION_REQUIRED,
  antigravityVerificationTarget
} from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-account-verification'
import { agentSessionSetupFor } from '../../../../../../src/shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatNoticeTone } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { scaledType } from '../messages/mobile-native-chat-message-styles'

export function MobileAntigravityVerificationAction({
  notice,
  tone,
  agentName,
  fontScale
}: {
  notice: NativeChatTextBlock
  tone: NativeChatNoticeTone | null
  agentName: string | undefined
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (
    agentSessionSetupFor(agentName)?.agent !== 'antigravity' ||
    tone !== 'error' ||
    notice.text !== ANTIGRAVITY_VERIFICATION_REQUIRED
  ) {
    return null
  }
  const target = antigravityVerificationTarget(notice.providerFrame)
  const label =
    target.kind === 'verify'
      ? t('chat.notice.verifyGoogleAccount', 'Verify Google account')
      : t('chat.notice.googleVerificationHelp', 'Google verification help')
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="link"
        accessibilityHint={target.host}
        onPress={() => openExternalLink(target.href)}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Text style={[styles.label, scaledType(typography.metaSize, fontScale, 5)]}>{label}</Text>
      </Pressable>
      <Text style={[styles.host, scaledType(typography.metaSize, fontScale, 5)]}>
        {target.host}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm
  },
  button: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.cardPillFill
  },
  pressed: {
    opacity: 0.7
  },
  label: {
    color: colors.textPrimary,
    fontWeight: '600'
  },
  host: {
    color: colors.textMuted
  }
}))
