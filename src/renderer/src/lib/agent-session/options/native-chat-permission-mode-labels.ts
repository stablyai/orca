// @protected-copy scope=file
// A permission's name and description: a language pack must never make Full access read as Ask.
import type { LucideIcon } from 'lucide-react'
import { FilePenLine, Hand, ShieldAlert, ShieldBan, ShieldCheck } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  AGENT_CHAT_PERMISSION_MODE_ICON_NAMES,
  type AgentChatPermissionMode,
  type AgentChatPermissionModeIconName
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'

const ICONS_BY_NAME: Record<AgentChatPermissionModeIconName, LucideIcon> = {
  Hand,
  FilePenLine,
  ShieldCheck,
  ShieldAlert,
  ShieldBan
}

export const NATIVE_CHAT_PERMISSION_MODE_ICONS = {
  'dont-ask': ICONS_BY_NAME[AGENT_CHAT_PERMISSION_MODE_ICON_NAMES['dont-ask']],
  ask: ICONS_BY_NAME[AGENT_CHAT_PERMISSION_MODE_ICON_NAMES.ask],
  'accept-edits': ICONS_BY_NAME[AGENT_CHAT_PERMISSION_MODE_ICON_NAMES['accept-edits']],
  auto: ICONS_BY_NAME[AGENT_CHAT_PERMISSION_MODE_ICON_NAMES.auto],
  'full-access': ICONS_BY_NAME[AGENT_CHAT_PERMISSION_MODE_ICON_NAMES['full-access']]
} as const satisfies Record<AgentChatPermissionMode, LucideIcon>

export function nativeChatPermissionModeLabel(
  mode: AgentChatPermissionMode,
  t: Translate = translate
): string {
  switch (mode) {
    case 'dont-ask':
      return t('components.native-chat.composer.permissionDontAsk', "Don't ask")
    case 'ask':
      return t('components.native-chat.composer.permissionAsk', 'Ask for approval')
    case 'accept-edits':
      return t('components.native-chat.composer.permissionAcceptEdits', 'Accept edits')
    case 'auto':
      return t('components.native-chat.composer.permissionAuto', 'Approve for me')
    case 'full-access':
      return t('components.native-chat.composer.permissionFullAccess', 'Full access')
  }
}

/** `agent` absent describes the mode for every agent, as the new-chat setting does. */
export function nativeChatPermissionModeDescription(
  mode: AgentChatPermissionMode,
  agent?: string | null,
  t: Translate = translate
): string {
  switch (mode) {
    case 'dont-ask':
      if (agent !== 'claude') {
        return t(
          'components.native-chat.composer.permissionDontAskSharedDescription',
          'Denies anything not explicitly allowed; never asks'
        )
      }
      return t(
        'components.native-chat.composer.permissionDontAskDescription',
        "Denies anything your settings don't allow; never asks"
      )
    case 'ask':
      if (agent === 'minimax-code') {
        return t(
          'components.native-chat.composer.permissionAskMiniMaxDescription',
          'Edits project files without asking; asks before other edits and riskier commands'
        )
      }
      if (agent !== 'claude') {
        return t(
          'components.native-chat.composer.permissionAskSharedDescription',
          "Asks before edits or commands it isn't already allowed to make"
        )
      }
      return t(
        'components.native-chat.composer.permissionAskDescription',
        "Asks before edits and commands your settings don't allow"
      )
    case 'accept-edits':
      if (agent === 'antigravity') {
        return t(
          'components.native-chat.composer.permissionAcceptEditsAntigravityDescription',
          'Approves file edits; asks for the rest'
        )
      }
      return t(
        'components.native-chat.composer.permissionAcceptEditsDescription',
        'Approves file edits and file commands; asks for the rest'
      )
    case 'auto':
      return t(
        'components.native-chat.composer.permissionAutoDescription',
        'Reviews approval requests for you'
      )
    case 'full-access':
      if (agent === 'codex') {
        return t(
          'components.native-chat.composer.permissionFullAccessCodexDescription',
          'Never asks; can edit any file and use the network'
        )
      }
      if (agent !== 'claude') {
        return t(
          'components.native-chat.composer.permissionFullAccessSharedDescription',
          'Never asks before edits or commands'
        )
      }
      return t(
        'components.native-chat.composer.permissionFullAccessDescription',
        'Never asks; in chats, not even for your ask rules and hooks'
      )
  }
}

export function nativeChatPermissionPickerTitle(t: Translate = translate): string {
  return t('components.native-chat.composer.permissions', 'Permissions')
}
