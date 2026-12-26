import {
  ANTIGRAVITY_VERIFICATION_REQUIRED,
  antigravityVerificationTarget
} from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-account-verification'
import { agentSessionSetupFor } from '../../../../../../src/shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatNoticeTone } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import type { MobileNativeChatCardAction } from '../kit/MobileNativeChatCardButton'

/** Antigravity's Google verification error: the button that opens Google's page, and its site. */
export function antigravityVerificationAction(
  notice: NativeChatTextBlock,
  tone: NativeChatNoticeTone | null,
  agentName: string | undefined,
  t: Translate
): { action: MobileNativeChatCardAction; site: string } | null {
  if (
    agentSessionSetupFor(agentName)?.agent !== 'antigravity' ||
    tone !== 'error' ||
    notice.text !== ANTIGRAVITY_VERIFICATION_REQUIRED
  ) {
    return null
  }
  const target = antigravityVerificationTarget(notice.providerFrame)
  return {
    action: {
      label:
        target.kind === 'verify'
          ? t('chat.notice.verifyGoogleAccount', 'Verify Google account')
          : t('chat.notice.googleVerificationHelp', 'Google verification help'),
      accessibilityHint: target.host,
      onPress: () => openExternalLink(target.href)
    },
    site: target.host
  }
}
