import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  isAgentChatPermissionMode,
  newChatPermissionModeForSettings
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { nativeChatPermissionModeLabel } from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'

/** Why a paired host may not run this chat: it would not apply the permission mode asked for. */
export function hostPermissionRefusedText(
  agentLabel: string,
  kind: 'refused' | 'unverified',
  requested: unknown = useAppStore.getState().settings?.nativeChatPermissionMode,
  t: Translate = translate
): string {
  return kind === 'unverified'
    ? t(
        'components.native-chat.hostPermission.unverified',
        "Quibo couldn't confirm the host's permissions for {{value0}}.",
        { value0: agentLabel }
      )
    : t(
        'components.native-chat.hostPermission.outdatedHost',
        'This host runs an older Quibo that ignores chat permissions, so {{value0}} would run here without asking. Update Quibo on this host to use {{value1}}.',
        {
          value0: agentLabel,
          value1: nativeChatPermissionModeLabel(
            isAgentChatPermissionMode(requested) ? requested : 'ask',
            t
          )
        }
      )
}

export function notifyHostPermissionRefused(agent: TuiAgent, kind: 'refused' | 'unverified'): void {
  const agentLabel = structuredAgentLabel(agent)
  toast.error(
    translate(
      'components.native-chat.hostPermission.launchRefused',
      'Quibo did not start a {{value0}} chat',
      { value0: agentLabel }
    ),
    {
      description: hostPermissionRefusedText(
        agentLabel,
        kind,
        newChatPermissionModeForSettings(agent, useAppStore.getState().settings)
      )
    }
  )
}
