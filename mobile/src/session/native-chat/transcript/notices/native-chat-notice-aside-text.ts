import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-launch-messages'
import * as Fallback from '../../../../../../src/shared/native-chat/transcript/notices/claude-model-fallback'
import * as CodexReroute from '../../../../../../src/shared/native-chat/transcript/notices/codex-model-reroute'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY
} from '../../../../../../src/shared/native-chat/transcript/notices/agent-account-switch-notice'
import type { NativeChatNoticeLook } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import type { Translate } from '../../../../i18n/mobile-i18n'

export function accountSwitchNoticeText(
  look: Extract<NativeChatNoticeLook, { kind: 'account-switch' }>,
  t: Translate
): string {
  return 'reason' in look
    ? t('chat.notice.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, {
        to: look.to,
        reason:
          look.reason === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
            ? t('chat.notice.antigravityNativeAccountChanged', ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
            : look.reason
      })
    : t('chat.notice.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, {
        from: look.from,
        to: look.to
      })
}

export function modelFallbackNoticeText(
  look: Extract<NativeChatNoticeLook, { kind: 'model-fallback' }>,
  t: Translate
): string {
  return look.provider === 'codex'
    ? t(
        'chat.notice.codexModelRerouted',
        CodexReroute.CODEX_MODEL_REROUTE_COPY,
        CodexReroute.codexModelRerouteLabels(look)
      )
    : t(
        'chat.notice.modelFallback',
        Fallback.CLAUDE_MODEL_FALLBACK_COPY,
        Fallback.claudeModelFallbackLabels(look)
      )
}
