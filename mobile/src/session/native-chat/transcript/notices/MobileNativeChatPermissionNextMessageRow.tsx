import { Text, View } from 'react-native'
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
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import { mobileNativeChatNoticeStylesSheet } from './mobile-native-chat-notice-styles'
import { MobileNativeChatToneIcon } from './MobileNativeChatToneIcon'

export function MobileNativeChatPermissionNextMessageRow({
  notice,
  fontScale
}: {
  notice: AgentPermissionNextMessageNotice
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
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
    <View style={[styles.card, styles.toneCard, styles.toneFill]}>
      <MobileNativeChatToneIcon icon={Info} color={colors.textMuted} fontScale={fontScale} />
      <View style={styles.toneText}>
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[
            styles.line,
            scaledType(chatReadingSize().body, fontScale),
            { color: colors.textMuted }
          ]}
        >
          {text}
        </Text>
      </View>
    </View>
  )
}
