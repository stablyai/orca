import { useEffect, useMemo, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import {
  nativeChatLiveLineIsGenericWorking,
  nativeChatTailRowKey
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'

/** How long the turn must show nothing new before the generic line appears. */
const GENERIC_LINE_HOLD_MS = 1_500

/** True once `key` has held for `ms`; state changes only when the timer fires. */
function useHeldFor(key: string | null, ms: number): boolean {
  const [held, setHeld] = useState<string | null>(null)
  useEffect(() => {
    if (key === null) {
      return
    }
    const timer = setTimeout(() => setHeld(key), ms)
    return () => clearTimeout(timer)
  }, [key, ms])
  return key !== null && held === key
}

/** The live line to draw: a running call names itself, and the generic line waits until
 *  the newest row and the trailing run have shown nothing new for a while. */
export function useNativeChatShownLiveLine(
  liveLine: NativeChatLiveLine | null,
  trailingRunLive: 'step' | 'gap' | null,
  tail: NativeChatMessage | undefined
): NativeChatLiveLine | null {
  const generic = useMemo(
    () => liveLine !== null && nativeChatLiveLineIsGenericWorking(liveLine),
    [liveLine]
  )
  const holdKey =
    generic && trailingRunLive !== 'step'
      ? `${trailingRunLive}\u0000${nativeChatTailRowKey(tail)}`
      : null
  const held = useHeldFor(holdKey, GENERIC_LINE_HOLD_MS)
  return generic && !held ? null : liveLine
}
