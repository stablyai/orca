// Child-session tracking state and completion/emit predicates shared by the Antigravity roster and emitter.

import type { NativeChatSubagentState } from '../../shared/native-chat/native-chat-types'
import type { FileTail } from './antigravity-brain-paths'
import type { SubagentKilledStat } from './antigravity-subagent-metadata'

export type PendingChildEmit = {
  updates: Record<string, unknown>[]
  index: number
  addedTokens: number
  turnEnded?: boolean
}

export type TrackedAntigravityChild = {
  id: string
  kind: 'swarm' | 'subagent'
  label: string
  state: NativeChatSubagentState
  tokens: number
  reportedState?: NativeChatSubagentState
  reportedLabel?: string
  reportedTokens?: number
  startedReported: boolean
  repliedToParent: boolean
  needsPostReplyDrain: boolean
  turnEnded: boolean
  needsFinalDrain: boolean
  finalDrainFailures: number
  pendingEmit?: PendingChildEmit
  pendingForceStarted: boolean
  tail: FileTail
  stepCursor: number
  subagentKilledStat?: SubagentKilledStat
  killReadFailures?: number
  stopAllFenceOffset?: number
}

export const isTerminalChildState = (state: NativeChatSubagentState): boolean =>
  state !== 'working' && state !== 'idle'

export const shouldCompleteRepliedSubagent = (child: TrackedAntigravityChild): boolean =>
  child.kind === 'subagent' &&
  child.state === 'working' &&
  child.repliedToParent &&
  child.turnEnded &&
  !child.needsPostReplyDrain &&
  child.tail.offset >= child.tail.size &&
  child.tail.remainder.length === 0

export function hasPendingChildEmit(child: TrackedAntigravityChild): boolean {
  return (
    child.pendingEmit !== undefined ||
    child.pendingForceStarted ||
    shouldCompleteRepliedSubagent(child) ||
    child.reportedState !== child.state ||
    child.reportedLabel !== child.label ||
    (child.tokens > 0 && child.reportedTokens !== child.tokens)
  )
}
