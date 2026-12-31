import { useEffect } from 'react'
import {
  primeStoredChatTranscripts,
  storedTabChatTranscriptIdentity
} from '../native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import type { MobileSessionTab } from './mobile-session-tabs'

// Unpacking a long chat blocks the page, so each waits its turn once the screen or the last switch has settled.
const SETTLE_MS = 500

/** Unpacks the phone's own copies of the chats on either side, so switching to one draws it on the first frame. */
export function usePrimedNeighbourChats(
  hostId: string,
  worktreeId: string,
  neighbours: readonly (MobileSessionTab | undefined)[]
): void {
  const chats = neighbours
    .map((tab) => (tab ? storedTabChatTranscriptIdentity(hostId, worktreeId, tab) : null))
    .filter((identity) => identity !== null)
    .join('\n')
  useEffect(() => {
    if (!chats) {
      return
    }
    const timers = chats
      .split('\n')
      .map((chat, at) =>
        setTimeout(() => void primeStoredChatTranscripts([chat]), SETTLE_MS * (at + 1))
      )
    return () => timers.forEach(clearTimeout)
  }, [chats])
}
