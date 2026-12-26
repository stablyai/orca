import { useEffect } from 'react'
import { returnMobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-draft-store'
import {
  claimMobileStructuredChatInFlightSends,
  mobileStructuredSavedReplyId
} from './mobile-structured-reply-recovery'
import {
  readMobileNativeChatInFlightSend,
  settleMobileNativeChatInFlightSend,
  useMobileNativeChatSavedInFlightVersion
} from './mobile-native-chat-in-flight-sends'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'
import {
  unconfirmedReplyQueuedMessage,
  unconfirmedSendMessage,
  unconfirmedSendRestoredMessage
} from './use-mobile-native-chat-unconfirmed-sends'

// Sends saved before the page last closed wait like live ones once their chat opens.
export function useRestoreSavedMobileStructuredSends(args: {
  composerScopeKey: string | null
  sessionId: string | null
  projection: { hasSettled: (clientMessageId: string) => boolean }
  recorded: (ids: readonly string[]) => Set<string>
  hold: (clientMessageId: string, onUnconfirmed: () => void) => void
  handBackUnlessRecorded: (clientMessageId: string, handBack: () => void) => void
  onSendError: MobileNativeChatSendErrorReporter
}): void {
  const {
    composerScopeKey,
    handBackUnlessRecorded,
    hold,
    onSendError,
    projection,
    recorded,
    sessionId
  } = args
  const savedInFlightVersion = useMobileNativeChatSavedInFlightVersion()
  useEffect(() => {
    if (sessionId === null) {
      return
    }
    for (const send of claimMobileStructuredChatInFlightSends(composerScopeKey, sessionId)) {
      const clientMessageId = send.clientMessageId ?? send.id
      const isReply = mobileStructuredSavedReplyId(clientMessageId) !== undefined
      if (
        projection.hasSettled(clientMessageId) ||
        (!isReply && recorded([clientMessageId]).has(clientMessageId))
      ) {
        settleMobileNativeChatInFlightSend(send.id, send.reply ? 'sent' : 'kept')
        continue
      }
      hold(clientMessageId, () =>
        handBackUnlessRecorded(clientMessageId, () => {
          if (readMobileNativeChatInFlightSend(send.id)) {
            const inBox = returnMobileNativeChatInFlightSend(send.id)
            onSendError(
              send.reply
                ? unconfirmedReplyQueuedMessage()
                : inBox && !send.command
                  ? unconfirmedSendRestoredMessage()
                  : unconfirmedSendMessage()
            )
          }
        })
      )
    }
  }, [
    composerScopeKey,
    handBackUnlessRecorded,
    hold,
    onSendError,
    projection,
    recorded,
    savedInFlightVersion,
    sessionId
  ])
}
