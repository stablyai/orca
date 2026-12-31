import type { AppState } from '@/store/types'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { NativeChatOlderPageResult } from './native-chat-pagination'
import type { CommandDetailAuthority } from '#shared/agent-session/view/live-read/command-detail-authority'

export type StructuredAgentSessionReadSnapshot = {
  state: StructuredAgentSessionState
  loadingOlder: boolean
  /** Bumped whenever older-page reads are invalidated (open, snapshot, reset, dispose). */
  olderHistoryGeneration: number
  initialHistoryAutoLoad: boolean
  providerSession?: AgentProviderSessionMetadata
  /** False from lost contact/read stop until state catches up to the host’s present. */
  current: boolean
  /** An attempt to catch up lost contact; it keeps retrying, and clears once current. */
  catchUpFailed?: boolean
}

export type StructuredAgentSessionLoadOlder = (bound?: {
  fromSequence: number
  generation: number
}) => Promise<NativeChatOlderPageResult>

export type StructuredAgentSessionReadOwner = {
  trackSend: (id: string) => {
    issue: () => void
    settle: (uncertain: boolean) => void
  }
  admit: (
    intent: string,
    valid: () => boolean,
    effect: (attempt: StructuredAgentSessionAdmission) => void | Promise<void>
  ) => Promise<void>
  publishCreated: (page: AgentSessionHistoryPage) => void
  retain: () => () => void
  activate: (effects: StructuredAgentSessionReadEffects) => () => void
  resync?: () => void
  /** Releases resources on LRU eviction without permanently blocking a concurrent render-phase reopen. */
  evict: () => void
  dispose: () => void
  getSnapshot: () => StructuredAgentSessionReadSnapshot
  loadOlder: StructuredAgentSessionLoadOlder
  retainHistory: () => (keepLoaded?: boolean) => void
  trimHistory: () => void
  /** Where the page a reader left at the end starts, or null for one left scrolled up; a release keeps it. */
  keepPageFrom: (sequence: number | null) => void
  /** Cuts a released chat to a small tail and says what that holds, or null when none is worth keeping. */
  shortenToTail: () => number | null
  subscribe: (listener: () => void) => () => void
  subscribeCommandsChanged: (listener: () => void) => () => void
  /** This reader's exact-command credit; openings are created only from it. */
  commandDetails?: Pick<CommandDetailAuthority, 'open' | 'inspect'>
}

export type StructuredAgentSessionAdmission = {
  current: () => boolean
  busy: () => boolean
  signal: AbortSignal
}

export type StructuredAgentSessionReadEffects = {
  getState: () => AppState
  subscribeRetryNow: (retry: () => void) => () => void
  /** This reader draws reply and reasoning text, so the host may send it live text while shown. */
  showsReplyText?: boolean
  hasReadingPosition?: () => boolean
}

/** Whether any active reader of a chat draws its reply text, and when that changes. */
export type StructuredAgentSessionReplyTextInterest = {
  shown: () => boolean
  subscribe: (changed: () => void) => () => void
  /** Calls `refresh` when a shown transcript view returns while the read is already active. */
  subscribeRefresh?: (refresh: () => void) => () => void
}
