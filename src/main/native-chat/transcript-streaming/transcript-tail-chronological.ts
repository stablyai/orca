import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { inTranscriptFileOrder } from './transcript-file-order'

/** Reverses newest-first tail entries into file order, numbering siblings from one record. */
export function orderTailTranscriptEntries(
  newestFirst: readonly { message: NativeChatMessage; offset: number }[],
  sourceOrder: boolean
): { chronological: { message: NativeChatMessage; offset: number }[]; latest: number } {
  let latest = Number.NEGATIVE_INFINITY
  let previousOffset: number | undefined
  let lineIndex = 0
  const chronological = newestFirst.toReversed().map((entry) => {
    lineIndex = entry.offset === previousOffset ? lineIndex + 1 : 0
    previousOffset = entry.offset
    const ordered = inTranscriptFileOrder(
      entry.message,
      latest,
      sourceOrder ? entry.offset : undefined,
      sourceOrder ? lineIndex : undefined
    )
    latest = ordered.latest
    return { message: ordered.message, offset: entry.offset }
  })
  return { chronological, latest }
}
