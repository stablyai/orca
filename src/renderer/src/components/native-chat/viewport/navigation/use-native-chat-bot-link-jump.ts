import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotLinkItemTarget,
  consumeBotLinkItem
} from '@/lib/agent-session/open/bot-link-item-target'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'

/** Opens the message a bot link names once this chat is shown and read: its row, or the live end
 *  when the link names none. */
export function useNativeChatBotLinkJump({
  isVisible,
  ready,
  sessionId,
  startHistoryJump,
  beginNavigation,
  releaseHistory,
  scrollToBottom
}: {
  isVisible: boolean
  ready: boolean
  sessionId: string | null
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  beginNavigation: () => void
  releaseHistory: () => void
  scrollToBottom: () => void
}): void {
  const linkTarget = useBotLinkItemTarget((state) => state.target)
  useEffect(() => {
    if (isVisible && ready && linkTarget && linkTarget.sessionId === sessionId) {
      const itemId = linkTarget.itemId
      if (itemId === undefined) {
        consumeBotLinkItem(linkTarget)
        beginNavigation()
        scrollToBottom()
        return
      }
      startHistoryJump({ kind: 'item', id: itemId }, (result) => {
        if (useBotLinkItemTarget.getState().target !== linkTarget) {
          return
        }
        consumeBotLinkItem(linkTarget)
        if (result === 'missing' || result === 'failed') {
          releaseHistory()
          scrollToBottom()
          toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
        }
      })
    }
  }, [
    isVisible,
    ready,
    linkTarget,
    sessionId,
    startHistoryJump,
    beginNavigation,
    releaseHistory,
    scrollToBottom
  ])
}
