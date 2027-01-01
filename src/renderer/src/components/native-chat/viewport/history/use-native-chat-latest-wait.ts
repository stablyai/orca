import { useNativeChatDelayedFlag } from '../use-native-chat-delayed-flag'
import type { NativeChatCatchUp } from './native-chat-catch-up'

/** Newest rows that land quickly should not flash a line. */
const LATEST_LINE_DELAY_MS = 400
const LATEST_LINE_LINGER_MS = 400

/** The newest rows are slow enough to say so to a reader at the end; stays briefly after they land. */
export function useNativeChatLatestWait({
  isVisible,
  catchUp,
  rowCount,
  awayFromEnd,
  selecting,
  transcriptKey
}: {
  isVisible: boolean
  catchUp: NativeChatCatchUp
  rowCount: number
  awayFromEnd: boolean
  selecting: boolean
  transcriptKey: string
}): boolean {
  const waits = catchUp === 'waiting'
  // Rows landing under a held selection push the end, and the line on it, out of view.
  const canShow =
    isVisible && rowCount > 0 && !awayFromEnd && catchUp !== 'failed' && (waits || !selecting)
  const slow = useNativeChatDelayedFlag(canShow && waits, LATEST_LINE_DELAY_MS, {
    lingerMs: LATEST_LINE_LINGER_MS,
    key: transcriptKey
  })
  return canShow && slow
}
