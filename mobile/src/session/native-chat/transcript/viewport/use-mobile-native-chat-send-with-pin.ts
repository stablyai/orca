import { useCallback, useRef, type RefObject } from 'react'
import type { MobileNativeChatPinnedTurn } from './use-mobile-native-chat-pinned-turn'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** Runs a send; once it lands, follows the tail unless the list pinned the sent row. */
export function useMobileNativeChatSendWithPin(args: {
  listRef: RefObject<MobileNativeChatListHandle | null>
  scopeKeyRef: RefObject<string>
  pinned: MobileNativeChatPinnedTurn
  jumpToTail: () => void
}): (send: () => Promise<boolean>) => Promise<boolean> {
  const { listRef, scopeKeyRef, pinned, jumpToTail } = args
  const sendsRef = useRef(0)
  return useCallback(
    async (send: () => Promise<boolean>) => {
      const scope = scopeKeyRef.current
      const mine = (sendsRef.current += 1)
      const before = pinned.current()
      listRef.current?.expectSentRow?.()
      const sent = await send()
      // Another chat may be open by now, or a later send may hold the pin.
      if (scopeKeyRef.current !== scope || (!sent && sendsRef.current !== mine)) {
        return sent
      }
      if (!sent) {
        listRef.current?.forgetSentRow?.()
        // Its echo may have been pinned already; no turn will come to release it.
        if (pinned.current() !== before) {
          pinned.release()
        }
        return false
      }
      // An earlier send's pin says nothing of this one: sent mid-reply, it lands below the fold.
      if (pinned.current() === before) {
        jumpToTail()
      }
      return true
    },
    [jumpToTail, listRef, pinned, scopeKeyRef]
  )
}
