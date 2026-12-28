// Whether a room's host can take attachments now, and the words for when it can't.
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { useNativeChatHostOutageTexts } from '../../native-chat/host-access/use-native-chat-host-send-gate'
import { useBotHostLabel } from '../hosts/use-bot-host-label'

export function useBotGroupAttachmentHost(group: BotGroup | undefined) {
  const t = useTranslate()
  const target = group ? botTarget(group) : null
  const runtimeEnvironmentId = target ? runtimeTargetEnvironmentId(target) : null
  const hostLabel = useBotHostLabel(group?.hostId ?? 'local')
  const remoteCapability = useStructuredAgentSessionHostCapabilityState(
    runtimeEnvironmentId !== null ? target : null,
    BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY,
    true
  )
  // An unknown paired-host capability still blocks `images` until verified, but never blames host version.
  const hostTakesAttachments = runtimeEnvironmentId === null || remoteCapability === 'supported'
  const hostName = hostLabel ?? t('bots.items.comment.thisServer', 'This server')
  // The room host's outage holds Send, and its live row's words say why nothing attaches.
  const { sendBlockedReason: outageReason, noticeText } = useNativeChatHostOutageTexts(target)
  const attachmentBlockedNotice =
    noticeText ??
    (remoteCapability === 'unsupported'
      ? t(
          'bots.groups.attachmentsHostTooOld',
          '{{host}} needs an update to attach files in group chats.',
          { host: hostName }
        )
      : t(
          'bots.groups.attachmentsHostUnreachable',
          "Can't reach {{host}}. Check that it's online and connected, then try again.",
          { host: hostName }
        ))
  return { runtimeEnvironmentId, hostTakesAttachments, outageReason, attachmentBlockedNotice }
}
