export const DESKTOP_READ_WINDOW = 300
export const UNFLUSHED_SETTLE_MS = 1_500

import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '#shared/native-chat/native-chat-types'
import type { ResolveSessionFileOptions } from '../session-file-resolver'

export type SubscribeNativeChatTranscriptArgs = ResolveSessionFileOptions & {
  agent: AgentType
  sessionId: string
  onAppend: (messages: NativeChatMessage[], lifecycle?: NativeChatTurnLifecycle) => void
  onInitialSnapshot?: (
    messages: NativeChatMessage[],
    hasMore: boolean,
    beforeOffset: number,
    error?: string,
    lifecycle?: NativeChatTurnLifecycle
  ) => void
  /** Report unflushed history once before snapshots so views can leave loading without claiming a settled read. */
  onTranscriptPending?: () => void
  onReplace?: (
    messages: NativeChatMessage[],
    hasMore: boolean,
    beforeOffset: number,
    lifecycle?: NativeChatTurnLifecycle
  ) => void
  /** Already-published rows rewritten in place: same ids, offsets and order. Absent falls back to onReplace. */
  onUpdate?: (messages: NativeChatMessage[]) => void
  /** Set by the subscribe path: adds rows from earlier files before an `initialLimit` window is published. */
  topUpWindow?: <
    P extends { messages: NativeChatMessage[]; hasMore: boolean; beforeOffset: number }
  >(
    filePath: string,
    page: P,
    signal: AbortSignal
  ) => Promise<P>
  initialLimit?: number
  sourceOrder?: boolean
  filePath?: string
  debounceMs?: number
  resolvePollIntervalMs?: number
  reconciliationIntervalMs?: number
}

export type NativeChatTranscriptSubscription = {
  unsubscribe: () => void
  watching: boolean
}
