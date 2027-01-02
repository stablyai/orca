import { useCallback, useState, type RefObject } from 'react'
import type { MobileNativeChatPinnedTurn } from './use-mobile-native-chat-pinned-turn'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** Runs sends and remembers which one holds the pin, so each cleans up only after itself. */
export function useMobileNativeChatSendWithPin(args: {
  listRef: RefObject<MobileNativeChatListHandle | null>
  pinned: MobileNativeChatPinnedTurn
  jumpToTail: () => void
  shouldKeepPlace: () => boolean
  /** Starts at a send; says later whether the reader has since scrolled away from the end. */
  watchReaderLeaving: () => () => boolean
}): {
  /** Keep the reading position if requested. Otherwise pin the sent row or follow the latest reply. */
  sendWithPin: (send: () => Promise<boolean>) => Promise<boolean>
  /** The list pinned a row: the latest send's, the only one it looks for. */
  notePinned: () => void
  /** Sends still running belong to the chat left behind, even if it is opened again. */
  chatChanged: () => void
} {
  const { listRef, pinned, jumpToTail, shouldKeepPlace, watchReaderLeaving } = args
  // Suppress jumps from a previous chat or before the reader chose to stay put.
  const [sends] = useState(() => ({ latest: 0, pinned: 0, ignoreThrough: 0 }))
  const sendWithPin = useCallback(
    async (send: () => Promise<boolean>) => {
      if (shouldKeepPlace()) {
        // An earlier queued send may still be waiting for a row or an acknowledgement.
        sends.ignoreThrough = sends.latest
        listRef.current?.keepPlaceOnSend?.()
        return send()
      }
      const mine = (sends.latest += 1)
      const readerLeft = watchReaderLeaving()
      listRef.current?.expectSentRow?.()
      const sent = await send()
      // A reader can suppress the jump while the previous pin still needs its queue answer.
      if (sends.pinned === mine) {
        listRef.current?.sentRowAnswered?.()
      }
      if (sent) {
        // Not pinned, as when sent mid-reply without a row: it lands below the fold.
        if (mine > sends.ignoreThrough && sends.pinned < mine) {
          if (!readerLeft()) {
            jumpToTail()
          } else if (sends.latest === mine) {
            // Its row may still draw, and would pull the reader down as well.
            listRef.current?.forgetSentRow?.()
          }
        }
        return true
      }
      if (mine > sends.ignoreThrough && sends.latest === mine) {
        listRef.current?.forgetSentRow?.()
      }
      // Its echo was pinned already; no turn will come to release it.
      if (sends.pinned === mine) {
        pinned.release()
      }
      return false
    },
    [jumpToTail, listRef, pinned, sends, shouldKeepPlace, watchReaderLeaving]
  )
  const notePinned = useCallback(() => {
    sends.pinned = sends.latest
  }, [sends])
  const chatChanged = useCallback(() => {
    sends.ignoreThrough = sends.latest
    sends.pinned = 0
  }, [sends])
  return { sendWithPin, notePinned, chatChanged }
}
