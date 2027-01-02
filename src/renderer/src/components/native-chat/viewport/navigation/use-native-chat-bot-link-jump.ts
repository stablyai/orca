import { useEffect, useEffectEvent, useLayoutEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotLinkItemTarget,
  consumeBotLinkItem
} from '@/lib/agent-session/open/bot-link-item-target'
import { tellBotLinkItem } from '@/lib/agent-session/open/bot-link-item-outcome'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'

/** Opens the message a bot link names once this chat is shown and read: its row, or the live end
 *  when the link names none. */
export function useNativeChatBotLinkJump({
  isVisible,
  ready,
  sessionId,
  isLoaded,
  startHistoryJump,
  beginNavigation,
  cancelRailJump,
  releaseHistory,
  scrollToBottom
}: {
  isVisible: boolean
  ready: boolean
  sessionId: string | null
  /** Whether the chat has the item, drawn here or not. */
  isLoaded: (itemId: string) => boolean
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  beginNavigation: () => void
  cancelRailJump: () => void
  releaseHistory: () => void
  scrollToBottom: () => void
}): void {
  const linkTarget = useBotLinkItemTarget((state) =>
    isVisible && ready && state.target?.sessionId === sessionId ? state.target : null
  )
  // Drop a prior fold before the landing effect sees rows that drew with this link.
  useLayoutEffect(() => {
    if (linkTarget) {
      cancelRailJump()
    }
  }, [cancelRailJump, linkTarget])
  const chatHas = useEffectEvent((itemId: string) => isLoaded(itemId))
  useEffect(() => {
    if (linkTarget) {
      beginNavigation()
      const itemId = linkTarget.itemId
      if (itemId === undefined) {
        consumeBotLinkItem(linkTarget)
        scrollToBottom()
        return
      }
      const onShown = () => tellBotLinkItem(linkTarget, 'shown')
      const target = { kind: 'item', id: itemId, unfold: true, highlight: true, onShown } as const
      startHistoryJump(target, (result) => {
        // Found is not shown yet: a folded row still has to mount, and the person may scroll away first.
        if (result !== 'landed') {
          tellBotLinkItem(
            linkTarget,
            result === 'missing' && !chatHas(itemId) ? 'not_found' : 'unknown'
          )
        }
        if (useBotLinkItemTarget.getState().target !== linkTarget) {
          return
        }
        consumeBotLinkItem(linkTarget)
        if (result === 'missing' || result === 'failed' || result === 'budget-exhausted') {
          releaseHistory()
          scrollToBottom()
          toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
        }
      })
    }
  }, [linkTarget, startHistoryJump, beginNavigation, releaseHistory, scrollToBottom])
}
