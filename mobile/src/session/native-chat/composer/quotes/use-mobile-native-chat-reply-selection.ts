import { useCallback, useContext, useRef, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import {
  useMobileNativeChatConversationState,
  type MobileNativeChatConversation
} from '../../conversation/use-mobile-native-chat-conversation-state'
import type { MobileNativeChatReplyTarget } from '../mobile-native-chat-composer-props'

export function useMobileNativeChatReplySelection(
  conversation: MobileNativeChatConversation,
  inputRef: RefObject<TextInputInstance | null> | undefined,
  onToast: ((text: string) => void) | undefined
) {
  const t = useMobileTranslation()
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const [target, setTarget] =
    useMobileNativeChatConversationState<MobileNativeChatReplyTarget>(conversation)
  const available = useRef(false)
  const select = useCallback(
    (next: MobileNativeChatReplyTarget) => {
      if (available.current) {
        setTarget(next)
        inputRef?.current?.focus()
      } else {
        onToast?.(t('components.native-chat.reply.unavailable', 'Reply unavailable'))
      }
    },
    [inputRef, onToast, setTarget, t]
  )
  const botReady = Boolean(bot?.botId && bot.sessionId === conversation.sessionId)
  return {
    actions: botReady
      ? {
          onReply: select,
          replyComposerAvailable: available,
          replyAgent: bot!.name.replace(/\s+/g, ' ').trim()
        }
      : {},
    composer: {
      reply: target ? { target, clear: () => setTarget(null, target) } : undefined,
      replyComposerAvailable: available,
      onReplySourceUnavailable: () =>
        onToast?.(t('components.native-chat.reply.originalUnavailable', 'Message unavailable'))
    }
  }
}
