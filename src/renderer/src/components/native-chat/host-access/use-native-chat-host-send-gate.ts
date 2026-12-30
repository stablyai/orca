import { useTranslate, type Translate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  useNativeChatHostPermissionGate,
  type NativeChatHostPermissionGate
} from './use-native-chat-host-permission-gate'
import { useOrcaAway } from '@/runtime/orca-away/orca-away-status'
import {
  ORCA_AWAY_OUTAGE,
  useNativeChatHostOutage,
  type NativeChatHostOutage
} from './use-native-chat-host-outage'
import { useNativeChatHostOutageNotice } from './use-native-chat-host-outage-notice'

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

/** `target`'s host outage as Send's hold reason and as its live row's words; null while it answers. */
export function useNativeChatHostOutageTexts(target: RuntimeClientTarget | null): {
  sendBlockedReason: string | null
  noticeText: string | null
} {
  const outage = useNativeChatHostOutage(target)
  const orcaAway = useOrcaAway()
  const noticeText = useNativeChatHostOutageNotice(outage)?.text ?? null
  return {
    sendBlockedReason: nativeChatHostOutageSendBlockedReason(
      orcaAway ? ORCA_AWAY_OUTAGE : outage,
      useTranslate()
    ),
    noticeText
  }
}

/** What holds Send on the chat's host: its permission check, or a host outage. */
export function useNativeChatHostSendGate(
  target: RuntimeClientTarget,
  agent: AgentType,
  outage: NativeChatHostOutage | null
): NativeChatHostPermissionGate {
  const t = useTranslate()
  const permission = useNativeChatHostPermissionGate(
    target,
    agent,
    structuredAgentLabel(agent),
    outage !== null && outage.kind !== 'reconnecting'
  )
  const orcaAway = useOrcaAway()
  const outageReason = nativeChatHostOutageSendBlockedReason(
    orcaAway ? ORCA_AWAY_OUTAGE : outage,
    t
  )
  if (permission.sendBlockedReason !== null || outageReason === null) {
    return permission
  }
  return { ...permission, sendBlockedReason: outageReason }
}
