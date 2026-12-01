// The faint lines about what an agent switched mid-chat: Claude's model, or the saved account.

import type { Translate } from '@/i18n/use-translate'
import * as Fallback from '../../../../../../shared/native-chat/transcript/notices/claude-model-fallback'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY,
  CHAT_ACCOUNT_SWITCH_COPY,
  CHAT_ACCOUNT_SWITCH_WAIT_COPY
} from '../../../../../../shared/native-chat/transcript/notices/agent-account-switch-notice'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { formatUsageLimitResetClock } from '../../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { getIntlLocaleForCopy } from '@/i18n/i18n'

export function nativeChatSwitchNoticeText(
  look: Extract<NativeChatNoticeLook, { kind: 'account-switch' | 'model-fallback' }>,
  t: Translate
): string {
  if (look.kind === 'account-switch') {
    if ('scope' in look) {
      const waitingKey = 'components.native-chat.notices.chatAccountSwitchWaiting'
      const locale = getIntlLocaleForCopy(waitingKey)
      return look.resetsAt === undefined
        ? t('components.native-chat.notices.chatAccountSwitch', CHAT_ACCOUNT_SWITCH_COPY, {
            to: look.to
          })
        : t(
            'components.native-chat.notices.chatAccountSwitchWaiting',
            CHAT_ACCOUNT_SWITCH_WAIT_COPY,
            {
              to: look.to,
              time: formatUsageLimitResetClock(look.resetsAt, undefined, locale, {
                hour24: locale.toLowerCase().startsWith('zh')
              })
            }
          )
    }
    return 'reason' in look
      ? t('components.native-chat.notices.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, {
          to: look.to,
          reason: look.reason
        })
      : t('components.native-chat.notices.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, {
          from: look.from,
          to: look.to
        })
  }
  return t(
    'components.native-chat.notices.modelFallback',
    Fallback.CLAUDE_MODEL_FALLBACK_COPY,
    Fallback.claudeModelFallbackLabels(look)
  )
}
