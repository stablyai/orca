import { setBoundedScopeCacheEntry } from '#shared/native-chat/input/composer/native-chat-scope-cache'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatResumePoint } from '#shared/rpc-contract/native-chat/native-chat-params'
import type { MobileNativeChatTab } from '../../conversation/mobile-native-chat-eligibility'
import {
  peekStoredChatTranscript,
  storedTabChatTranscriptIdentity
} from './mobile-native-chat-transcript-store'

/** Chats whose rows, row keys and reading state the page keeps between visits. */
export const MAX_CACHED_TRANSCRIPTS = 8

export type MobileNativeChatCachedTranscript = {
  messages: NativeChatMessage[]
  hasMore: boolean
  beforeOffset: number | null
  // Set while the rows are an earlier launch's stored copy that no read in this page has confirmed.
  savedAt?: number
}

// The first layer, for this page's lifetime; the phone's store (mobile-native-chat-transcript-store) is the second.
export const mobileNativeChatTranscriptCache = new Map<string, MobileNativeChatCachedTranscript>()

export function cacheMobileNativeChatTranscript(
  identity: string,
  transcript: MobileNativeChatCachedTranscript
): void {
  setBoundedScopeCacheEntry(
    mobileNativeChatTranscriptCache,
    identity,
    transcript,
    MAX_CACHED_TRANSCRIPTS
  )
}

/** This page's rows for a chat, else the phone's stored copy once read; undefined when neither is held. */
export function heldMobileNativeChatTranscript(
  identity: string
): MobileNativeChatCachedTranscript | undefined {
  const cached = mobileNativeChatTranscriptCache.get(identity)
  if (cached) {
    return cached
  }
  const stored = peekStoredChatTranscript(identity)
  return stored?.kind === 'terminal' ? stored : undefined
}

/** Whether this page, or the phone's store as far as it is read, has rows of a terminal tab's chat. */
export function holdsTerminalChat(
  hostId: string,
  worktreeId: string,
  tab: MobileNativeChatTab | null
): boolean {
  const identity = tab && storedTabChatTranscriptIdentity(hostId, worktreeId, tab)
  return identity !== null && heldMobileNativeChatTranscript(identity) !== undefined
}

/** Older hosts send rows with no file offset; those get a normal snapshot. */
export function mobileNativeChatResumePoint(
  messages: readonly NativeChatMessage[]
): NativeChatResumePoint | null {
  const newest = messages.at(-1)
  return newest?.transcriptOrder === undefined
    ? null
    : {
        id: newest.id,
        transcriptOrder: newest.transcriptOrder,
        timestamp: newest.timestamp ?? null
      }
}
