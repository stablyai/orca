import { useTranslate, type Translate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  useNativeChatHostPermissionGate,
  type NativeChatHostPermissionGate
} from './use-native-chat-host-permission-gate'
import { useNativeChatHostOutage, type NativeChatHostOutage } from './use-native-chat-host-outage'

/** Why Send waits on the chat's host: a stopped WSL distro only Start may boot, or a host that is reconnecting or offline. */
export function nativeChatHostOutageSendBlockedReason(
  outage: NativeChatHostOutage | null,
  t: Translate
): string | null {
  if (!outage) {
    return null
  }
  if (outage.kind === 'stopped') {
    return t('components.native-chat.hostOutage.startToSend', 'Start {{distro}} to send.', {
      distro: outage.hostLabel
    })
  }
  return outage.kind === 'offline'
    ? t('components.native-chat.hostOutage.offline', '{{hostName}} is offline', {
        hostName: outage.hostLabel
      })
    : t('components.native-chat.hostOutage.reconnecting', '{{hostName}} is reconnecting…', {
        hostName: outage.hostLabel
      })
}

/** The outage text that holds Send on `target`'s host; null while it answers. */
export function useNativeChatHostOutageSendBlockedReason(
  target: RuntimeClientTarget | null
): string | null {
  return nativeChatHostOutageSendBlockedReason(useNativeChatHostOutage(target), useTranslate())
}

/** What holds Send on the chat's host: its permission check, or a host outage. */
export function useNativeChatHostSendGate(
  target: RuntimeClientTarget,
  agent: AgentType,
  outage: NativeChatHostOutage | null
): NativeChatHostPermissionGate {
  const t = useTranslate()
  const permission = useNativeChatHostPermissionGate(target, agent, structuredAgentLabel(agent))
  const outageReason = nativeChatHostOutageSendBlockedReason(outage, t)
  if (permission.sendBlockedReason !== null || outageReason === null) {
    return permission
  }
  return { ...permission, sendBlockedReason: outageReason }
}
