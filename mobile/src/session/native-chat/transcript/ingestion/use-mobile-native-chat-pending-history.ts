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
  const search = useRef<{ id: string; head: string; pages: number } | null>(null)
  useEffect(() => {
    if (
      !session?.hasMore ||
      session.status !== 'ready' ||
      session.olderPages !== 'idle' ||
      !pending.length
    ) {
      return
    }
    const head = session.messages[0]?.id
    if (!head) {
      return
    }
    const boundaries = nativeChatPendingBoundaries(pending, session.messages)
    const missing = pending.find(
      (entry) =>
        entry.delivery === undefined &&
        (entry.afterEmptyTranscriptSessionId !== undefined ||
          (entry.afterMessageId && boundaries.get(entry.afterMessageId) === null))
    )
    if (!missing) {
      return
    }
    const previous = search.current?.id === missing.id ? search.current : null
    const pages = previous?.pages ?? 0
    if (previous?.head === head || pages >= NATIVE_CHAT_MAX_FILL_PAGES) {
      return
    }
    search.current = { id: missing.id, head, pages: pages + 1 }
    session.loadEarlier()
  }, [session, pending])
}
