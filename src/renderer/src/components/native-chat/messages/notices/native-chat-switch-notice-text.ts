// The lines about what an agent switched mid-chat: its model, the saved account, or a
// permission pick waiting for the next message.

import type { Translate } from '@/i18n/use-translate'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import { agentPermissionSettingsSourceName } from '../../../../../../shared/agent-launch/permissions/agent-permission-settings-source'
import * as Fallback from '../../../../../../shared/native-chat/transcript/notices/claude-model-fallback'
import * as CodexReroute from '../../../../../../shared/native-chat/transcript/notices/codex-model-reroute'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY
} from '../../../../../../shared/native-chat/transcript/notices/agent-account-switch-notice'
import {
  AGENT_PERMISSION_NEXT_MESSAGE_COPY,
  AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY
} from '../../../../../../shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { nativeChatPermissionModeLabel } from '../../session/options/controls/native-chat-permission-mode-labels'

export function nativeChatSwitchNoticeText(
  look: Extract<
    NativeChatNoticeLook,
    { kind: 'account-switch' | 'model-fallback' | 'permission-next-message' }
  >,
  t: Translate
): string {
  if (look.kind === 'account-switch') {
    return 'reason' in look
      ? t('components.native-chat.notices.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, {
          to: look.to,
          reason:
            look.reason === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
              ? t(
                  'components.native-chat.notices.antigravityNativeAccountChanged',
                  ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
                )
              : look.reason
        })
      : t('components.native-chat.notices.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, {
          from: look.from,
          to: look.to
        })
  }
  if (look.kind === 'permission-next-message') {
    return look.mode === 'own'
      ? t(
          'components.native-chat.notices.permissionOwnNextMessage',
          AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY,
          { agent: agentPermissionSettingsSourceName(look.agent) }
        )
      : t(
          'components.native-chat.notices.permissionNextMessage',
          AGENT_PERMISSION_NEXT_MESSAGE_COPY,
          { mode: nativeChatPermissionModeLabel(look.mode, t) }
        )
  }
  if (look.provider === 'codex') {
    return t(
      'components.native-chat.notices.codexModelRerouted',
      CodexReroute.CODEX_MODEL_REROUTE_COPY,
      CodexReroute.codexModelRerouteLabels(look)
    )
  }
  return t(
    'components.native-chat.notices.modelFallback',
    Fallback.CLAUDE_MODEL_FALLBACK_COPY,
    Fallback.claudeModelFallbackLabels(look)
  )
}
