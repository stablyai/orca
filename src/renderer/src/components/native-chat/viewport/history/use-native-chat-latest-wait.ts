import { useNativeChatDelayedFlag } from '../use-native-chat-delayed-flag'
import type { NativeChatCatchUp } from './native-chat-catch-up'

/** Newest rows that land quickly should not flash a line. */
const LATEST_LINE_DELAY_MS = 400

/** The newest rows are slow enough to say so to a reader at the end. */
export function useNativeChatLatestWait({
  isVisible,
  catchUp,
  rowCount,
  awayFromEnd,
  transcriptKey
}: {
  isVisible: boolean
  catchUp: NativeChatCatchUp
  rowCount: number
  awayFromEnd: boolean
  transcriptKey: string
}): boolean {
  return useNativeChatDelayedFlag(
    isVisible && rowCount > 0 && !awayFromEnd && catchUp === 'waiting',
    LATEST_LINE_DELAY_MS,
    { key: transcriptKey }
  )
}
