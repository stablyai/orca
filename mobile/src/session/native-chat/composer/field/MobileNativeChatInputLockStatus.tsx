import { useContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CloudOff, MonitorUp } from 'lucide-react-native'
import { Presence } from '../../../../components/motion/AutoHeight'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../../transcript/messages/mobile-native-chat-message-styles'
import { stylesSheet } from '../../mobile-native-chat-view-styles'
import { MobileHeldBotContext } from '../../use-mobile-held-bot'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import type { MobileNativeChatHostOutage } from '../../status/mobile-native-chat-host-outage'
import { useThemedStyles } from '../../../../theme/themed-styles'

/** The line above a locked composer: why it waits, or which host is out. */
export function MobileNativeChatInputLockStatus({
  lockReason,
  waitingText,
  hostOutage
}: {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText: string
  hostOutage: MobileNativeChatHostOutage | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const type = chatMetaType(useNativeChatFontScale())
  const heldBot = useContext(MobileHeldBotContext)
  const outage =
    lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
      ? hostOutage
      : null
  const moving = outage
    ? null
    : heldBot === 'moved'
      ? t('host.routeNotice.botMoved', 'This bot is on another computer now.')
      : heldBot?.movingTo
        ? t(
            'bots.move.phone.moving',
            '{{name}} is moving to {{computer}}. You can write to it there in a moment.',
            { name: heldBot.name, computer: heldBot.movingTo }
          )
        : null
  const text = moving ?? (lockReason === 'waiting' ? waitingText : (outage?.text ?? null))
  // Why always mounted: the polite live region must exist before its text changes.
  return (
    <View accessibilityLiveRegion="polite">
      <Presence>
        {text ? (
          <View style={styles.inputLockStatusRow}>
            {moving ? <MonitorUp size={type.fontSize} color={colors.textMuted} /> : null}
            {outage?.holdsSends ? <CloudOff size={type.fontSize} color={colors.textMuted} /> : null}
            <Text style={[styles.inputLockStatus, type]}>{text}</Text>
            {outage?.onReconnect ? (
              <Pressable
                accessibilityRole="button"
                onPress={outage.onReconnect}
                style={({ pressed }) => [styles.retryPill, pressed && styles.retryPillPressed]}
              >
                <Text style={[styles.retryPillLabel, type]}>
                  {t('common.offline.reconnect', 'Reconnect')}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </Presence>
    </View>
  )
}
