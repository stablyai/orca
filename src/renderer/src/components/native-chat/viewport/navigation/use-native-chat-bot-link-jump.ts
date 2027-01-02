import { useEffect, useLayoutEffect } from 'react'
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
  cancelRailJump,
  releaseHistory,
  scrollToBottom,
  returnToLive
}: {
  isVisible: boolean
  ready: boolean
  sessionId: string | null
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  beginNavigation: () => void
  cancelRailJump: () => void
  releaseHistory: () => void
  scrollToBottom: () => void
  /** Set while an older window of the history shows. */
  returnToLive: (() => void) | undefined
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
  useEffect(() => {
    if (linkTarget) {
      beginNavigation()
      const { itemId, mailId } = linkTarget
      const id = mailId ?? itemId
      if (id === undefined) {
        consumeBotLinkItem(linkTarget)
        scrollToBottom()
        return
      }
      const mail = mailId !== undefined
      // An older window can lack a newer message: look only at its loaded rows, then at the live ones.
      const older = mail ? returnToLive : undefined
      const budget = older ? { pages: 0 } : undefined
      startHistoryJump({ kind: 'item', id, mail, budget }, (result) => {
        if (useBotLinkItemTarget.getState().target !== linkTarget) {
          return
        }
        if (older && (result === 'missing' || result === 'budget-exhausted')) {
          older()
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
  }, [linkTarget, startHistoryJump, beginNavigation, releaseHistory, scrollToBottom, returnToLive])
}
