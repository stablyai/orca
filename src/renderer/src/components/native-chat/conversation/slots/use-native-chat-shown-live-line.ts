import { useEffect, useMemo, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import {
  nativeChatContentTail,
  nativeChatLiveLineIsGenericWorking,
  nativeChatTailRowKey,
  nativeChatTailShowsText
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'

/** How long the turn must show nothing new before the generic line appears. */
const GENERIC_LINE_HOLD_MS = 1_500

/** The live line to draw. One slot ends the turn: a running call names itself, the generic line
 *  waits until the turn shows nothing new for a while, and once the slot shows it stays until
 *  reply text or a running call replaces it in the same commit. State changes only on edges. */
export function useNativeChatShownLiveLine(
  liveLine: NativeChatLiveLine | null,
  trailingRunLive: 'step' | 'gap' | null,
  messages: readonly NativeChatMessage[]
): NativeChatLiveLine | null {
  const generic = useMemo(
    () => liveLine !== null && nativeChatLiveLineIsGenericWorking(liveLine),
    [liveLine]
  )
  const tail = nativeChatContentTail(messages)
  const quietKey =
    liveLine !== null && trailingRunLive !== 'step' ? nativeChatTailRowKey(tail) : null
  // The quiet stretch the slot shows for.
  const [held, setHeld] = useState<string | null>(null)
  const specific = liveLine !== null && !generic
  const [wasSpecific, setWasSpecific] = useState(false)
  let next = held
  if (specific !== wasSpecific) {
    setWasSpecific(specific)
    // A specific line (thinking, waiting) mounts the slot; the generic line takes it over in place.
    if (specific && quietKey !== null) {
      next = quietKey
    }
  }
  if (
    next !== null &&
    (quietKey === null || (next !== quietKey && nativeChatTailShowsText(tail)))
  ) {
    next = null
  }
  if (next !== held) {
    setHeld(next)
  }
  useEffect(() => {
    if (quietKey === null) {
      return
    }
    const timer = setTimeout(() => setHeld((current) => current ?? quietKey), GENERIC_LINE_HOLD_MS)
    return () => clearTimeout(timer)
  }, [quietKey])
  return generic && next === null ? null : liveLine
}
