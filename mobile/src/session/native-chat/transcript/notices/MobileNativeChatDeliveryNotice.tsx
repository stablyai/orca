// A held message's word: a quiet pill while it waits, or Not sent with Send again.
import { useContext, useState } from 'react'
import { CircleAlert, Clock } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import {
  MobileNativeChatDeliveryContext,
  type MobileNativeChatDeliveryNotice as Notice
} from './mobile-native-chat-delivery'

/** The word under a sent message the chat's view holds one for (`MobileNativeChatDeliveryContext`). */
export function MobileNativeChatMessageDelivery({ message }: { message: NativeChatMessage }) {
  const t = useMobileTranslation()
  const held = useContext(MobileNativeChatDeliveryContext)?.notices.get(message.id)
  const notice = message.unreadSteer
    ? {
        text: t('components.native-chat.steer.unread', 'Steer · waiting to be read'),
        waiting: true
      }
    : held
  return notice ? (
    <View className="mt-1">
      <MobileNativeChatDeliveryNotice notice={notice} />
    </View>
  ) : null
}

export function MobileNativeChatDeliveryNotice({ notice }: { notice: Notice }) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const [sending, setSending] = useState(false)
  const { onSendAgain } = notice
  return (
    <View className="flex-row items-center gap-2">
      <View className="flex-row items-center gap-1 rounded-full bg-fill px-2 py-0.5">
        {notice.waiting ? (
          <Icon icon={Clock} size={16} color={colors.mutedForeground} />
        ) : (
          <Icon icon={CircleAlert} size={16} color={colors.dangerText} />
        )}
        <Text variant="caption" tone="muted">
          {notice.text}
        </Text>
      </View>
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
          <Text variant="caption" tone="brand">
            {t('chat.sharedHeld.sendAgain', 'Send again')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}
