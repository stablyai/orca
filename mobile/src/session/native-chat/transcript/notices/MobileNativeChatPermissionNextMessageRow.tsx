import { Info } from 'lucide-react-native'
import { agentPermissionSettingsSourceName } from '../../../../../../src/shared/agent-launch/permissions/agent-permission-settings-source'
import {
  AGENT_PERMISSION_NEXT_MESSAGE_COPY,
  AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY,
  type AgentPermissionNextMessageNotice
} from '../../../../../../src/shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import { mobilePermissionModeLabel } from '../../../../bots/mobile-permission-mode-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'
import {
  HAIRLINE_BORDER,
  NOTICE_TONE_CARD_CLASS,
  NOTICE_TONE_ICON
} from './mobile-native-chat-notice-styles'

export function MobileNativeChatPermissionNextMessageRow({
  notice,
  fontScale
}: {
  notice: AgentPermissionNextMessageNotice
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const text =
    notice.mode === 'own'
      ? t('chat.notice.permissionOwnNextMessage', AGENT_PERMISSION_OWN_NEXT_MESSAGE_COPY, {
          agent: agentPermissionSettingsSourceName(notice.agent)
        })
      : t('chat.notice.permissionNextMessage', AGENT_PERMISSION_NEXT_MESSAGE_COPY, {
          mode: mobilePermissionModeLabel(notice.mode, t)
        })
  return (
    <View className={NOTICE_TONE_CARD_CLASS} style={HAIRLINE_BORDER}>
      <Info
        size={16 * fontScale}
        color={colors.mutedForeground}
        strokeWidth={ICON_STROKE}
        style={NOTICE_TONE_ICON}
      />
      <View className="flex-1">
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="body"
          tone="muted"
          style={zoomedText('body', fontScale)}
        >
          {text}
        </Text>
      </View>
    </View>
  )
}
