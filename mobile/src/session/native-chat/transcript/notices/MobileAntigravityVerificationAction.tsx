import {
  ANTIGRAVITY_VERIFICATION_REQUIRED,
  antigravityVerificationTarget
} from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-account-verification'
import { agentSessionSetupFor } from '../../../../../../src/shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatNoticeTone } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'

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
    <View className="mt-2 flex-row flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="secondary"
        label={label}
        accessibilityHint={target.host}
        onPress={() => openExternalLink(target.href)}
      />
      <Text variant="caption" tone="muted" style={zoomedText('caption', fontScale)}>
        {target.host}
      </Text>
    </View>
  )
}
