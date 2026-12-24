// A held message's word: a quiet pill while it waits, or Not sent with Send again.
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CircleAlert, Clock } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatSendNowContext } from './mobile-native-chat-send-now'
import {
  MobileNativeChatDeliveryContext,
  type MobileNativeChatDeliveryNotice as Notice
} from './mobile-native-chat-delivery'

/** The word under a sent message the chat's view holds one for (`MobileNativeChatDeliveryContext`). */
export function MobileNativeChatMessageDelivery({ message }: { message: NativeChatMessage }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const held = useContext(MobileNativeChatDeliveryContext)?.notices.get(message.id)
  const sendNow = useContext(MobileNativeChatSendNowContext)
  if (message.notAnswered && !message.from) {
    // A quiet word, never the red Not sent state: the agent has this message.
    return (
      <View style={styles.under}>
        <Text style={styles.text}>
          {message.notAnswered === 'stop'
            ? t('components.native-chat.steer.notAnsweredStop', 'Not answered before Stop')
            : t('components.native-chat.steer.notAnswered', 'Not answered')}
        </Text>
      </View>
    )
  }
  const { sendNowId } = message
  const notice = message.unreadSteer
    ? {
        text: t('components.native-chat.steer.unread', 'Waiting to be read'),
        waiting: true,
        ...(sendNow && sendNowId ? { onSendNow: () => sendNow(sendNowId) } : {})
      }
    : held
  return notice ? (
    <View style={styles.under}>
      <MobileNativeChatDeliveryNotice notice={notice} />
    </View>
  ) : null
}

export function MobileNativeChatDeliveryNotice({ notice }: { notice: Notice }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [sending, setSending] = useState(false)
  const { onSendAgain, onSendNow } = notice
  return (
    <View style={styles.row}>
      <View style={styles.pill}>
        {notice.waiting ? (
          <Clock size={13} color={colors.textMuted} />
        ) : (
          <CircleAlert size={13} color={colors.statusRed} />
        )}
        <Text style={styles.text}>{notice.text}</Text>
      </View>
      {onSendNow ? (
        <Pressable
          accessibilityRole="button"
          disabled={sending}
          hitSlop={8}
          onPress={() => {
            setSending(true)
            void onSendNow().finally(() => setSending(false))
          }}
        >
          <Text style={styles.action}>{t('components.native-chat.steer.sendNow', 'Send now')}</Text>
        </Pressable>
      ) : null}
      {onSendAgain ? (
        <Pressable
          accessibilityRole="button"
          disabled={sending}
          hitSlop={8}
          onPress={() => {
            setSending(true)
            void onSendAgain().finally(() => setSending(false))
          }}
        >
          <Text style={styles.action}>{t('chat.sharedHeld.sendAgain', 'Send again')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  under: { marginTop: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.bgRaised,
    borderRadius: 999,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2
  },
  text: { fontSize: typography.metaSize, color: colors.textSecondary },
  action: { fontSize: typography.metaSize, color: colors.accentBlue }
}))
