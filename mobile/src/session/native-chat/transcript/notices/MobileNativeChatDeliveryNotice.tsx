// A held message's word: a quiet pill while it waits, or Not sent with Send again.
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CircleAlert, Clock } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileNativeChatDeliveryContext,
  type MobileNativeChatDeliveryNotice as Notice
} from './mobile-native-chat-delivery'

/** The word under a sent message the chat's view holds one for (`MobileNativeChatDeliveryContext`). */
export function MobileNativeChatMessageDelivery({
  message,
  fontScale
}: {
  message: NativeChatMessage
  fontScale: number
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const held = useContext(MobileNativeChatDeliveryContext)?.notices.get(message.id)
  if (message.notAnswered && !message.from) {
    // A quiet word, never the red Not sent state: the agent has this message.
    return (
      <View style={styles.under}>
        <Text style={[styles.text, chatMetaType(fontScale)]}>
          {message.notAnswered === 'stop'
            ? t('components.native-chat.steer.notAnsweredStop', 'Not answered before Stop')
            : t('components.native-chat.steer.notAnswered', 'Not answered')}
        </Text>
      </View>
    )
  }
  const notice = message.unreadSteer
    ? {
        text: t('components.native-chat.steer.unread', 'Waiting to be read'),
        waiting: true
      }
    : held
  return notice ? (
    <View style={styles.under}>
      <MobileNativeChatDeliveryNotice notice={notice} fontScale={fontScale} />
    </View>
  ) : null
}

export function MobileNativeChatDeliveryNotice({
  notice,
  fontScale = 1
}: {
  notice: Notice
  fontScale?: number
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [sending, setSending] = useState(false)
  const { onSendAgain, onEdit } = notice
  const type = chatMetaType(fontScale)
  return (
    <ReadFirst style={styles.row}>
      <View style={styles.pill} accessibilityRole={notice.waiting ? undefined : 'alert'}>
        {notice.waiting ? (
          <Clock size={type.fontSize} color={colors.textMuted} />
        ) : (
          <CircleAlert size={type.fontSize} color={colors.statusRed} />
        )}
        <Text style={[styles.text, type]}>{notice.text}</Text>
      </View>
      {onSendAgain ? (
        <Pressable
          accessibilityRole="button"
          disabled={sending}
          onPress={() => {
            setSending(true)
            void onSendAgain().finally(() => setSending(false))
          }}
          style={({ pressed }) => [styles.target, pressed && pressedStyle]}
        >
          <Text style={[styles.action, type]}>{t('chat.sharedHeld.sendAgain', 'Send again')}</Text>
        </Pressable>
      ) : null}
      {onEdit ? (
        <Pressable accessibilityRole="button" disabled={sending} hitSlop={8} onPress={onEdit}>
          <Text style={[styles.action, type]}>{t('common.edit', 'Edit')}</Text>
        </Pressable>
      ) : null}
    </ReadFirst>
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
  text: { color: colors.textSecondary },
  // The page ignores hitSlop, so the target is real padding around the words.
  target: { paddingVertical: spacing.sm, marginVertical: -spacing.sm },
  action: { color: colors.textPrimary, fontWeight: '500' }
}))
