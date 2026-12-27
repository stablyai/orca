import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY,
  AGENT_ACCOUNT_UNKNOWN_COPY,
  agentAccountUnknownCopy,
  agentAccountUnknownCopyUsable,
  type AgentAccountSwitchNotice,
  type AgentAccountUnknownCopy
} from '../../../../../../src/shared/native-chat/transcript/notices/agent-account-switch-notice'
import { mobileI18n, type Translate } from '../../../../i18n/mobile-i18n'

const UNKNOWN_ACCOUNT_KEYS: Record<AgentAccountUnknownCopy, string> = {
  accountSwitchFromUnknown: 'chat.notice.accountSwitchFromUnknown',
  accountSwitchToUnknown: 'chat.notice.accountSwitchToUnknown',
  accountSwitchBothUnknown: 'chat.notice.accountSwitchBothUnknown',
  accountNotMovedToUnknown: 'chat.notice.accountNotMovedToUnknown'
}

export function nativeChatAccountSwitchNoticeText(
  notice: AgentAccountSwitchNotice,
  t: Translate
): string {
  const values =
    'reason' in notice && notice.reason === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
      ? {
          ...notice,
          reason: t(
            'chat.notice.antigravityNativeAccountChanged',
            ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
          )
        }
      : notice
  const unknown = agentAccountUnknownCopy(notice)
  // Until a language has the sentence, its usual one around the English label beats all English.
  if (
    unknown &&
    agentAccountUnknownCopyUsable(
      unknown,
      mobileI18n.getResource(mobileI18n.language, 'translation', UNKNOWN_ACCOUNT_KEYS[unknown])
    )
  ) {
    return t(UNKNOWN_ACCOUNT_KEYS[unknown], AGENT_ACCOUNT_UNKNOWN_COPY[unknown], values)
  }
  return 'reason' in notice
    ? t('chat.notice.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, values)
    : t('chat.notice.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, values)
}
