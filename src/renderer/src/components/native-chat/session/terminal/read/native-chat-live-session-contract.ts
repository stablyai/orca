import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type {
  NativeChatMessage,
  NativeChatSession,
  NativeChatTurnLifecycle
} from '#shared/native-chat/native-chat-types'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'

export type ReadState =
  | { phase: 'loading' }
  /** Awaiting an unpublished transcript is unsettled; the empty list is not real history yet. */
  | { phase: 'awaiting' }
  | { phase: 'ready'; messages: NativeChatMessage[] }
  | { phase: 'error'; error: string }

/** loading/awaiting have no settled history; errors remain distinct so their surface stays visible. */
export function isNativeChatTranscriptUnsettled(phase: ReadState['phase']): boolean {
  return phase === 'loading' || phase === 'awaiting'
}

export type NativeChatLiveSession = NativeChatSession & {
  /** Latest provider turn boundary, used to settle orphaned running tool rows. */
  transcriptLifecycle?: NativeChatTurnLifecycle
  /** Hook-reported human wait not yet ended by the transcript; absent on hookless lanes. */
  hookAwaitingInput?: boolean
  /** Reconciled host work before read errors or retained-history presentation override status. */
  hookWorking?: boolean
  /** True when an older page may still exist (the last read filled the window). */
  hasMore: boolean
  loadingEarlier: boolean
  /** Reset paging failures when source/snapshot replacement starts a new generation. */
  olderHistoryGeneration: number
  /** Bumped when loaded transcript rows are replaced or trimmed; unchanged across reconnects. */
  transcriptGeneration?: number
  /** Set while an older page shows in place of the live tail: goes back to the tail. */
  returnToLive?: () => void
  beginQuestionLive?: () => {
    restore: (isCurrent?: () => boolean) => number | null
    discard: () => void
  } | null
  /** Changes when the owning terminal transcript is rebound or replaced. */
  transcriptIdentity?: string
  /** Names the conversation a rewind or /clear replaced, so its kept view state never carries over. */
  conversationKey?: string
  /** Resolve after page publication; concurrent calls share the in-flight read. */
  loadEarlier: () => Promise<NativeChatOlderPageResult>
  /** A parked view keeps shared history until it returns or unmounts. */
  /** Shared source initial autofill ends after a deliberate return; browsing stays per view. */
  initialHistoryAutoLoad?: boolean
  retainHistory?: () => (keepLoaded?: boolean) => void
  /** Release browsed pages at the reader's own return to the newest reply; false while a hold keeps them. */
  trimHistory?: () => boolean | void
  /** Where the page being left starts, or null, for a source that trims a chat nobody shows. */
  keepPageFrom?: (sequence: number | null) => void
  /** Use raw read phase for history decisions; a working hook can hide loading in session status. */
  readPhase: ReadState['phase']
  /** True only when caught up to host state; terminal-backed reads cannot prove what arrived while hidden. */
  readCurrent?: boolean
  /** Catching up lost contact and is retrying, so older history is offered by hand meanwhile. */
  catchUpFailed?: boolean
}

export type UseNativeChatLiveSessionArgs = {
  /** Composite `${tabId}:${leafId}` hook-entry key. */
  paneKey: string
  agent: AgentType
  /** Null until reported; use live hook state before there is a session to read. */
  sessionId: string | null
  /** Prefer the hook’s authoritative path over reconstruction from sessionId. */
  transcriptPath?: string | null
  /** Non-null routes reads/subscriptions to the owning remote host; null uses local IPC. */
  runtimeEnvironmentId?: string | null
  /** False suspends transcript IO while retaining the last committed session. */
  enabled?: boolean
}
