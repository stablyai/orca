import { Pressable, Text, View } from 'react-native'
import { CloudOff } from 'lucide-react-native'
import { Presence } from '../../../../components/motion/AutoHeight'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../../transcript/messages/mobile-native-chat-message-styles'
import { stylesSheet } from '../../mobile-native-chat-view-styles'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import type { MobileNativeChatHostOutage } from '../../status/mobile-native-chat-host-outage'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type {
  MobileNativeChatAgentNotice,
  MobileNativeChatAgentNoticeAction
} from '../../status/mobile-native-chat-agent-presence-copy'

/** The line above a locked composer: why it waits, which host is out, or what became of the agent. */
export function MobileNativeChatInputLockStatus({
  lockReason,
  waitingText,
  hostOutage,
  agentNotice = null
}: {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText: string
  hostOutage: MobileNativeChatHostOutage | null
  agentNotice?: MobileNativeChatAgentNotice | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const type = chatMetaType(useNativeChatFontScale())
  const outage =
    lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
      ? hostOutage
      : null
  // A waiting or offline composer explains itself first; the agent's line takes any other state.
  const notice = lockReason === 'waiting' || outage ? null : agentNotice
  const text = lockReason === 'waiting' ? waitingText : (outage?.text ?? notice?.text ?? null)
  const reconnect = outage?.onReconnect
    ? {
        id: 'reconnect',
        label: t('common.offline.reconnect', 'Reconnect'),
        onPress: outage.onReconnect
      }
    : null
  const actions = reconnect ? [reconnect] : (notice?.actions ?? [])
  // Why always mounted: the polite live region must exist before its text changes.
  return (
    <View accessibilityLiveRegion="polite">
      <Presence>
        {text ? (
          <View>
            <View style={styles.inputLockStatusRow}>
              {outage?.holdsSends ? (
                <CloudOff size={type.fontSize} color={colors.textMuted} />
              ) : null}
              <Text style={[styles.inputLockStatus, type]}>{text}</Text>
              {actions.length === 1 ? <LockStatusAction action={actions[0]} /> : null}
            </View>
            {actions.length > 1 ? (
              <View style={styles.agentNoticeActions}>
                {actions.map((action) => (
                  <LockStatusAction key={action.id} action={action} />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </Presence>
    </View>
  )
}

function LockStatusAction({
  action
}: {
  action: MobileNativeChatAgentNoticeAction
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const type = chatMetaType(useNativeChatFontScale())
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: action.disabled === true }}
      disabled={action.disabled}
      onPress={action.onPress}
      style={({ pressed }) => [
        styles.retryPill,
        action.primary && styles.primaryPill,
        action.disabled && styles.pillDisabled,
        pressed && styles.retryPillPressed
      ]}
    >
      <Text style={[styles.retryPillLabel, type, action.primary && styles.primaryPillLabel]}>
        {action.label}
      </Text>
    </Pressable>
  )
}
