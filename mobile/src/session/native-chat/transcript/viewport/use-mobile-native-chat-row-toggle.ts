import { useCallback, type RefObject } from 'react'
import type { MobileNativeChatRowToggle } from './mobile-native-chat-leave-tail-context'
import type { MobileNativeChatTailViewport } from './mobile-native-chat-tail-viewport'
import type { MobileNativeChatPinnedTurn } from './use-mobile-native-chat-pinned-turn'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** Opening a row stops following the end; opening or closing one follows it again if the reader is
 *  still, or again, there once the row is laid out. */
export function useMobileNativeChatRowToggle(args: {
  listRef: RefObject<MobileNativeChatListHandle | null>
  viewport: MobileNativeChatTailViewport
  pinned: MobileNativeChatPinnedTurn
  followingRef: RefObject<boolean>
  /** An opened or closed row waits for its layout; any other follow decision ends the wait. */
  toggledRowRef: RefObject<boolean>
  /** The reader left the end only by opening a row; any other follow decision ends that. */
  detachedByOpenRowRef: RefObject<boolean>
  setFollowing: (next: boolean) => void
  releaseFollow: () => void
}): {
  onRowToggle: MobileNativeChatRowToggle
  onLaidOut: () => void
  detachedByOpenRow: () => boolean
} {
  const { listRef, viewport, pinned, followingRef, toggledRowRef, detachedByOpenRowRef } = args
  const { setFollowing, releaseFollow } = args

  const followIfAtEnd = useCallback(() => {
    const list = listRef.current
    const fromEnd = list?.fromEnd ? list.fromEnd() : viewport.fromEnd()
    if (fromEnd !== null && fromEnd <= 1 && !pinned.active()) {
      setFollowing(true)
      list?.notePlace?.()
    }
  }, [listRef, pinned, setFollowing, viewport])

  const onLaidOut = useCallback(() => {
    if (toggledRowRef.current) {
      toggledRowRef.current = false
      followIfAtEnd()
    }
  }, [followIfAtEnd, toggledRowRef])

  const onRowToggle = useCallback<MobileNativeChatRowToggle>(
    (opening, atEnd = false) => {
      listRef.current?.markRows?.()
      if (opening && atEnd && followingRef.current) {
        return
      }
      if (opening) {
        const onlyByOpenRow = followingRef.current || detachedByOpenRowRef.current
        releaseFollow()
        detachedByOpenRowRef.current = onlyByOpenRow
        listRef.current?.notePlace?.()
        toggledRowRef.current = true
      } else if (!followingRef.current) {
        // Closing can only shorten the chat, so a reader already at the end stays there.
        followIfAtEnd()
        toggledRowRef.current = !followingRef.current
      }
    },
    [detachedByOpenRowRef, followIfAtEnd, followingRef, listRef, releaseFollow, toggledRowRef]
  )

  const detachedByOpenRow = useCallback(() => detachedByOpenRowRef.current, [detachedByOpenRowRef])

  return { onRowToggle, onLaidOut, detachedByOpenRow }
}
