import { Info } from 'lucide-react-native'
import { agentPermissionSettingsSourceName } from '../../../../../../src/shared/agent-launch/permissions/agent-permission-settings-source'
import {
  AGENT_PERMISSION_NEXT_MESSAGE_COPY,
  AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY,
  type AgentPermissionNextMessageNotice
} from '../../../../../../src/shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import { mobilePermissionModeLabel } from '../../../../bots/settings/mobile-permission-mode-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatNoticeCard } from './MobileNativeChatNoticeCard'

export function MobileNativeChatPermissionNextMessageRow({
  notice,
  fontScale
}: {
  notice: AgentPermissionNextMessageNotice
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const text =
    notice.mode === 'own'
      ? t('chat.notice.permissionOwnNextMessage', AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY, {
          agent: agentPermissionSettingsSourceName(notice.agent)
        })
      : t('chat.notice.permissionNextMessage', AGENT_PERMISSION_NEXT_MESSAGE_COPY, {
          mode: mobilePermissionModeLabel(notice.mode, t)
        })
  return <MobileNativeChatNoticeCard icon={Info} tone="neutral" text={text} fontScale={fontScale} />
}
