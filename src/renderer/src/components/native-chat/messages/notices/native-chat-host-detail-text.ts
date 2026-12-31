import type { Translate } from '@/i18n/use-translate'
import * as Antigravity from '#shared/agent-accounts/antigravity/antigravity-launch-messages'
import { WINDOWS_DAEMON_ACCESS_DENIED } from '#shared/agent-session/failures/agent-session-failure-copy'

/** A failure's Details in the user's language when they are a sentence Orca's host wrote. */
export function nativeChatHostDetailText(raw: string, t: Translate): string {
  switch (raw) {
    case WINDOWS_DAEMON_ACCESS_DENIED:
      return t(
        'components.native-chat.failureWords.windowsDaemonAccessDenied',
        WINDOWS_DAEMON_ACCESS_DENIED
      )
    case Antigravity.ANTIGRAVITY_ACCOUNT_TYPE_UNSUPPORTED:
      return t(
        'components.native-chat.failureWords.antigravityAccountTypeUnsupported',
        Antigravity.ANTIGRAVITY_ACCOUNT_TYPE_UNSUPPORTED
      )
    case Antigravity.ANTIGRAVITY_CLOUD_PROJECT_MISSING:
      return t(
        'components.native-chat.failureWords.antigravityCloudProjectMissing',
        Antigravity.ANTIGRAVITY_CLOUD_PROJECT_MISSING
      )
    case Antigravity.ANTIGRAVITY_API_KEY_UNREADABLE:
      return t(
        'components.native-chat.failureWords.antigravityApiKeyUnreadable',
        Antigravity.ANTIGRAVITY_API_KEY_UNREADABLE
      )
    case Antigravity.ANTIGRAVITY_API_KEY_MISSING:
      return t(
        'components.native-chat.failureWords.antigravityApiKeyMissing',
        Antigravity.ANTIGRAVITY_API_KEY_MISSING
      )
    default:
      return raw
  }
}
