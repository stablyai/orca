import { useCallback, type RefObject } from 'react'
import type { MobileNativeChatTailViewport } from './mobile-native-chat-tail-viewport'
import type { MobileNativeChatPinnedTurn } from './use-mobile-native-chat-pinned-turn'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** Opening a row stops following the end; closing it follows again if the reader is back there. */
export function useMobileNativeChatRowToggle(args: {
  listRef: RefObject<MobileNativeChatListHandle | null>
  viewport: MobileNativeChatTailViewport
  pinned: MobileNativeChatPinnedTurn
  followingRef: RefObject<boolean>
  /** A closed row waits for its layout; any other follow decision ends the wait. */
  closedRowRef: RefObject<boolean>
  setFollowing: (next: boolean) => void
  releaseFollow: () => void
}): { onRowToggle: (opening: boolean) => void; onLaidOut: () => void } {
  const { listRef, viewport, pinned, followingRef, closedRowRef, setFollowing, releaseFollow } =
    args

  const followIfAtEnd = useCallback(() => {
    const list = listRef.current
    const fromEnd = list?.fromEnd ? list.fromEnd() : viewport.fromEnd()
    if (fromEnd !== null && fromEnd <= 1 && !pinned.active()) {
      setFollowing(true)
      list?.notePlace?.()
    }
  }, [listRef, pinned, setFollowing, viewport])

  const onLaidOut = useCallback(() => {
    if (closedRowRef.current) {
      closedRowRef.current = false
      followIfAtEnd()
    }
  }, [closedRowRef, followIfAtEnd])

  const onRowToggle = useCallback(
    (opening: boolean) => {
      if (opening) {
        releaseFollow()
        listRef.current?.notePlace?.()
      } else if (!followingRef.current) {
        // Closing can only shorten the chat, so a reader already at the end stays there.
        followIfAtEnd()
        closedRowRef.current = !followingRef.current
      }
    },
    [closedRowRef, followIfAtEnd, followingRef, listRef, releaseFollow]
  )

  return { onRowToggle, onLaidOut }
}
