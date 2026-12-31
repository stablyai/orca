import { useEffect, useEffectEvent } from 'react'
import type { NativeChatCatchUp } from './native-chat-catch-up'

/** Text selected while the newest rows are still loading stays put when they land. */
export function useNativeChatSelectionHoldsPlace(
  selecting: boolean,
  catchUp: NativeChatCatchUp,
  holdPlace: () => () => void
): void {
  const onSelect = useEffectEvent(() => (catchUp === 'waiting' ? holdPlace() : undefined))
  useEffect(() => (selecting ? onSelect() : undefined), [selecting])
}
