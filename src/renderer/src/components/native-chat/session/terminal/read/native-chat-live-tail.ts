import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  applyAppend,
  boundNativeChatWindow,
  replaceList,
  type NativeChatMerger
} from '../../../../../../../shared/native-chat/transcript/streaming/native-chat-merge'

/** Extra live rows kept under a scrolled-up reader before the oldest are let go. */
export const NATIVE_CHAT_BROWSING_LIVE_ROWS = 2000

/** Append within the window. `detached` means the tail slid past the base, so showing both would hide the rows between. */
export function appendNativeChatLiveTail(args: {
  merger: NativeChatMerger
  incoming: readonly NativeChatMessage[]
  base: readonly NativeChatMessage[]
  limit: number
  /** Size a detached tail falls back to; absent while a reader is browsing. */
  detachedLimit?: number
}): { list: NativeChatMessage[]; detached: boolean } {
  const { merger, incoming, base, limit, detachedLimit } = args
  const oldestId = (merger.list[0] ?? incoming[0])?.id
  const list = applyAppend(merger, incoming, limit)
  const startId = list[0]?.id
  if (startId === oldestId || base.some((message) => message.id === startId)) {
    return { list, detached: false }
  }
  if (detachedLimit !== undefined) {
    replaceList(merger, boundNativeChatWindow(list, detachedLimit))
  }
  return { list: merger.list, detached: true }
}
