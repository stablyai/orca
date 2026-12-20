// The lines about what an agent switched mid-chat: its model, the saved account, or a
// permission pick waiting for the next message.

import { i18n } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import { agentPermissionSettingsSourceName } from '../../../../../../shared/agent-launch/permissions/agent-permission-settings-source'
import * as Fallback from '../../../../../../shared/native-chat/transcript/notices/claude-model-fallback'
import * as CodexReroute from '../../../../../../shared/native-chat/transcript/notices/codex-model-reroute'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY,
  AGENT_ACCOUNT_UNKNOWN_COPY,
  agentAccountUnknownCopy,
  agentAccountUnknownCopyUsable,
  type AgentAccountUnknownCopy
} from '../../../../../../shared/native-chat/transcript/notices/agent-account-switch-notice'
import {
  AGENT_PERMISSION_NEXT_MESSAGE_COPY,
  AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY
} from '../../../../../../shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import { AGENT_PERMISSION_KEPT_COPY } from '../../../../../../shared/native-chat/transcript/notices/agent-permission-kept-notice'
import { tuiAgentDisplayName } from '../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { nativeChatPermissionModeLabel } from '../../session/options/controls/native-chat-permission-mode-labels'

const UNKNOWN_ACCOUNT_KEYS: Record<AgentAccountUnknownCopy, string> = {
  accountSwitchFromUnknown: 'components.native-chat.notices.accountSwitchFromUnknown',
  accountSwitchToUnknown: 'components.native-chat.notices.accountSwitchToUnknown',
  accountSwitchBothUnknown: 'components.native-chat.notices.accountSwitchBothUnknown',
  accountNotMovedToUnknown: 'components.native-chat.notices.accountNotMovedToUnknown'
}

export function nativeChatSwitchNoticeText(
  look: Extract<
    NativeChatNoticeLook,
    { kind: 'account-switch' | 'model-fallback' | 'permission-next-message' | 'permission-kept' }
  >,
  t: Translate
): string {
  if (look.kind === 'permission-kept') {
    return t('components.native-chat.notices.permissionKept', AGENT_PERMISSION_KEPT_COPY, {
      agent: tuiAgentDisplayName(look.agent) ?? look.agent,
      mode: nativeChatPermissionModeLabel(look.mode, t),
      running: nativeChatPermissionModeLabel(look.running, t)
    })
  }
  if (look.kind === 'account-switch') {
    const values =
      'reason' in look && look.reason === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
        ? {
            ...look,
            reason: t(
              'components.native-chat.notices.antigravityNativeAccountChanged',
              ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
            )
          }
        : look
    const unknown = agentAccountUnknownCopy(look)
    // Until a language has the sentence, its usual one around the English label beats all English.
    if (
      unknown &&
      agentAccountUnknownCopyUsable(
        unknown,
        i18n.getResource(i18n.language, 'translation', UNKNOWN_ACCOUNT_KEYS[unknown])
      )
    ) {
      return t(UNKNOWN_ACCOUNT_KEYS[unknown], AGENT_ACCOUNT_UNKNOWN_COPY[unknown], values)
    }
    return 'reason' in look
      ? t('components.native-chat.notices.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, values)
      : t('components.native-chat.notices.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, values)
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
