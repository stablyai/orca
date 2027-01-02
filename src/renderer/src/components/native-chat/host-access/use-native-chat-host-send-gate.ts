import { useTranslate, type Translate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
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
import {
  sharedBotEndedText,
  useNativeChatHostOutageNotice
} from './use-native-chat-host-outage-notice'

/** Why Send waits on the chat's host: a stopped WSL distro only Start may boot, or a host that is reconnecting or offline. */
function nativeChatHostOutageSendBlockedReason(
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
  if (outage.kind === 'ended') {
    return sharedBotEndedText(t)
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

/** What holds Send on the chat's host: its permission check, a host outage, or its bot's pause. */
export function useNativeChatHostSendGate(
  target: RuntimeClientTarget,
  agent: AgentType,
  outage: NativeChatHostOutage | null,
  pausedReason: string | null
): NativeChatHostPermissionGate {
  const t = useTranslate()
  const executionHostId = getRuntimeTargetHostId(target)
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const agentLabel = recomputeOn([revision, statuses], () =>
    structuredAgentLabel(agent, executionHostId, statuses)
  )
  const permission = useNativeChatHostPermissionGate(
    target,
    agent,
    agentLabel,
    outage !== null && outage.kind !== 'reconnecting'
  )
  const orcaAway = useOrcaAway()
  const reason =
    nativeChatHostOutageSendBlockedReason(orcaAway ? ORCA_AWAY_OUTAGE : outage, t) ?? pausedReason
  if (permission.sendBlockedReason !== null || reason === null) {
    return permission
  }
  return { ...permission, sendBlockedReason: reason }
}
