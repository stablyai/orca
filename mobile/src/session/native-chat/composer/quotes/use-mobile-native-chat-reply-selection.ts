import { useCallback, useContext, useRef, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  MobileNativeChatBotIdentityContext,
  MobileNativeChatInBotChatContext
} from '../../mobile-native-chat-bot-identity'
import {
  useMobileNativeChatConversationState,
  type MobileNativeChatConversation
} from '../../conversation/use-mobile-native-chat-conversation-state'
import type { MobileNativeChatReplyTarget } from '../mobile-native-chat-composer-props'

export function useMobileNativeChatReplySelection(
  conversation: MobileNativeChatConversation,
  agent: string,
  inputRef: RefObject<TextInputInstance | null> | undefined,
  onToast: ((text: string) => void) | undefined
) {
  const t = useMobileTranslation()
  const inBotChat = useContext(MobileNativeChatInBotChatContext)
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const [target, setTarget] =
    useMobileNativeChatConversationState<MobileNativeChatReplyTarget>(conversation)
  const available = useRef(false)
  const select = useCallback(
    (next: MobileNativeChatReplyTarget) => {
      if (available.current) {
        setTarget(next)
        inputRef?.current?.focus()
      }
    },
    [inputRef, setTarget]
  )
  const replyAgent = bot?.name.replace(/\s+/g, ' ').trim() || (tuiAgentDisplayName(agent) ?? agent)
  return {
    actions: inBotChat ? { onReply: select, replyComposerAvailable: available, replyAgent } : {},
    composer: inBotChat
      ? {
          reply: target ? { target, clear: () => setTarget(null, target) } : undefined,
          replyComposerAvailable: available,
          onReplySourceUnavailable: () =>
            onToast?.(t('components.native-chat.reply.originalUnavailable', 'Message unavailable'))
        }
      : {}
  }
}
