import { useEffect, useEffectEvent } from 'react'
import type { NativeChatCatchUp } from './native-chat-catch-up'

/** Text selected while the newest rows are still loading stays put when they land, as after a scroll up. */
export function useNativeChatSelectionLeavesEnd(
  selecting: boolean,
  catchUp: NativeChatCatchUp,
  leaveEnd: () => void
): void {
  const holdsText = selecting && catchUp === 'waiting'
  const onSelected = useEffectEvent(leaveEnd)
  useEffect(() => {
    if (holdsText) {
      onSelected()
    }
  }, [holdsText])
}
