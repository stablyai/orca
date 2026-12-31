import { useContext, useMemo } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
import { settleMobileNativeChatInFlightSend } from '../../composer/delivery/mobile-native-chat-in-flight-sends'
import { returnMobileNativeChatInFlightSend } from '../../composer/drafts/mobile-native-chat-draft-store'
import type { MobileNativeChatPendingItem } from '../projection/mobile-native-chat-render-data'
import {
  MobileNativeChatDeliveryContext,
  type MobileNativeChatDelivery,
  type MobileNativeChatDeliveryNotice
} from './mobile-native-chat-delivery'

/** Not sent, Send again and Edit under each message the terminal refused, beside any words the chat already holds. */
export function useMobileNativeChatRefusedSends(args: {
  pending: readonly MobileNativeChatPendingItem[]
  /** Null while the agent waits on a prompt, which the words would answer. */
  send: ((text: string, intent: MobileNativeChatSendIntent) => Promise<boolean>) | null
  withdraw?: (id: string) => void
}): MobileNativeChatDelivery | null {
  const { pending, send, withdraw } = args
  const held = useContext(MobileNativeChatDeliveryContext)
  const t = useMobileTranslation()
  return useMemo(() => {
    const refused = pending.filter((item) => item.resend)
    if (refused.length === 0) {
      return held
    }
    const notices = new Map<string, MobileNativeChatDeliveryNotice>(held?.notices)
    for (const { id, text, resend } of refused) {
      notices.set(id, {
        text: t('chat.sharedHeld.notSent', 'Not sent'),
        waiting: false,
        ...(send && resend
          ? {
              onSendAgain: () =>
                send(text, {
                  queued: resend,
                  onHandBack: () => void returnMobileNativeChatInFlightSend(id),
                  onQueued: () => {
                    settleMobileNativeChatInFlightSend(id, 'queued')
                    withdraw?.(id)
                  }
                })
            }
          : {}),
        onEdit: () => {
          returnMobileNativeChatInFlightSend(id)
          withdraw?.(id)
        }
      })
    }
    return { pending: held?.pending ?? [], notices }
  }, [held, pending, send, t, withdraw])
}
