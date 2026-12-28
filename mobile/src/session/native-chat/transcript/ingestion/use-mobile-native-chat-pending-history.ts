import { useEffect, useRef } from 'react'
import { NATIVE_CHAT_MAX_FILL_PAGES } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-fill-page-limit'
import { nativeChatPendingBoundaries } from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-pending-occurrence'
import type { MobileNativeChatSession } from '../../conversation/use-mobile-native-chat-session'
import type { MobileNativeChatPendingMessage } from '../sending/mobile-native-chat-pending-echo'

// A missing send boundary can mean either a gap on reconnect or a queued prompt. Only a real row settles it.
export function useMobileNativeChatPendingHistory(
  session: MobileNativeChatSession | null,
  pending: readonly MobileNativeChatPendingMessage[]
): void {
  const pagesBySend = useRef(new Map<string, number>())
  useEffect(() => {
    if (
      !session?.hasMore ||
      session.status !== 'ready' ||
      session.olderPages !== 'idle' ||
      !session.messages.length ||
      !pending.length
    ) {
      return
    }
    const boundaries = nativeChatPendingBoundaries(pending, session.messages)
    const missing = pending.filter(
      (entry) =>
        entry.delivery === undefined &&
        (pagesBySend.current.get(entry.id) ?? 0) < NATIVE_CHAT_MAX_FILL_PAGES &&
        (entry.afterEmptyTranscriptSessionId !== undefined ||
          (entry.afterMessageId && boundaries.get(entry.afterMessageId) === null))
    )
    if (!missing.length) {
      return
    }
    // One page searches for every missing send, so it counts against each.
    for (const { id } of missing) {
      pagesBySend.current.set(id, (pagesBySend.current.get(id) ?? 0) + 1)
    }
    session.loadEarlier(1)
  }, [session, pending])
}
