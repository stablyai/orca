import { useCallback, useState, type RefObject } from 'react'
import type { MobileNativeChatPinnedTurn } from './use-mobile-native-chat-pinned-turn'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** Runs sends and remembers which one holds the pin, so each cleans up only after itself. */
export function useMobileNativeChatSendWithPin(args: {
  listRef: RefObject<MobileNativeChatListHandle | null>
  pinned: MobileNativeChatPinnedTurn
  jumpToTail: () => void
  /** Starts at a send; says later whether the reader has since scrolled away from the end. */
  watchReaderLeaving: () => () => boolean
}): {
  /** Runs a send; once it lands, follows the tail unless the list pinned the sent row or the reader left. */
  sendWithPin: (send: () => Promise<boolean>) => Promise<boolean>
  /** The list pinned a row: the latest send's, the only one it looks for. */
  notePinned: () => void
  /** Sends still running belong to the chat left behind, even if it is opened again. */
  chatChanged: () => void
} {
  const { listRef, pinned, jumpToTail, watchReaderLeaving } = args
  // Sends are numbered from 1: the latest, the last one pinned, and the last one of a chat since left.
  const [sends] = useState(() => ({ latest: 0, pinned: 0, left: 0 }))
  const sendWithPin = useCallback(
    async (send: () => Promise<boolean>) => {
      const mine = (sends.latest += 1)
      const readerLeft = watchReaderLeaving()
      listRef.current?.expectSentRow?.()
      const sent = await send()
      if (mine <= sends.left) {
        return sent
      }
      if (sends.pinned === mine) {
        listRef.current?.sentRowAnswered?.()
      }
      if (sent) {
        // Not pinned, as when sent mid-reply without a row: it lands below the fold.
        if (sends.pinned < mine && !readerLeft()) {
          jumpToTail()
        } else if (sends.pinned < mine && sends.latest === mine) {
          // Its row may still draw, and would pull the reader down as well.
          listRef.current?.forgetSentRow?.()
        }
        return true
      }
      if (sends.latest === mine) {
        listRef.current?.forgetSentRow?.()
      }
      // Its echo was pinned already; no turn will come to release it.
      if (sends.pinned === mine) {
        pinned.release()
      }
      return false
    },
    [jumpToTail, listRef, pinned, sends, watchReaderLeaving]
  )
  const notePinned = useCallback(() => {
    sends.pinned = sends.latest
  }, [sends])
  const chatChanged = useCallback(() => {
    sends.left = sends.latest
  }, [sends])
  return { sendWithPin, notePinned, chatChanged }
}
