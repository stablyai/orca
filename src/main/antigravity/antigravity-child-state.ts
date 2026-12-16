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
  stoppedByRestartNotice?: boolean
  pendingSwarmReopen?: boolean
  error?: string
  reportedError?: string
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

// markFailed is the only writer of `error`; later state changes leave it stale, so report it only while failed.
const reportableChildError = (child: TrackedAntigravityChild): string | undefined =>
  child.state === 'failed' ? child.error : undefined

export function buildChildStatusNotification(
  rootSessionId: string,
  child: TrackedAntigravityChild,
  forceStarted = false
): Record<string, unknown> | null {
  const error = reportableChildError(child)
  const unchanged =
    child.reportedState === child.state &&
    child.reportedLabel === child.label &&
    child.reportedError === error &&
    (child.tokens === 0 || child.reportedTokens === child.tokens)
  if (unchanged && !forceStarted) {
    return null
  }
  const started = forceStarted || (!child.startedReported && !isTerminalChildState(child.state))
  child.startedReported ||= started
  child.reportedState = child.state
  child.reportedLabel = child.label
  child.reportedError = error
  child.reportedTokens = child.tokens
  return {
    type: 'status',
    rootSessionId,
    childSessionId: child.id,
    label: child.label,
    state: child.state,
    ...(started ? { started: true } : {}),
    ...(child.tokens > 0 ? { tokens: child.tokens } : {}),
    ...(error ? { error } : {})
  }
}

export function hasPendingChildEmit(child: TrackedAntigravityChild): boolean {
  const error = reportableChildError(child)
  return (
    child.pendingEmit !== undefined ||
    child.pendingForceStarted ||
    child.pendingSwarmReopen === true ||
    shouldCompleteRepliedSubagent(child) ||
    child.reportedState !== child.state ||
    child.reportedLabel !== child.label ||
    child.reportedError !== error ||
    (child.tokens > 0 && child.reportedTokens !== child.tokens)
  )
}

export const isChildActiveWork = (child: TrackedAntigravityChild): boolean =>
  child.state === 'working' ||
  child.needsFinalDrain ||
  hasPendingChildEmit(child) ||
  (!isTerminalChildState(child.state) && child.tail.offset < child.tail.size)

export const isIdleOrRestartStoppedSwarm = (child: TrackedAntigravityChild): boolean =>
  child.kind === 'swarm' && (child.state === 'idle' || child.stoppedByRestartNotice === true)

export const isEvictableChild = (child: TrackedAntigravityChild): boolean =>
  isTerminalChildState(child.state) && !child.needsFinalDrain && !hasPendingChildEmit(child)

export function clearSwarmRestartFlags(child: TrackedAntigravityChild): void {
  child.stoppedByRestartNotice = false
  child.pendingSwarmReopen = false
}

export function clearSettledStopAllFences(
  children: Iterable<TrackedAntigravityChild>,
  parentOffset: number,
  truncated = false
): void {
  for (const child of children) {
    if (
      child.stopAllFenceOffset !== undefined &&
      (truncated || parentOffset >= child.stopAllFenceOffset)
    ) {
      child.stopAllFenceOffset = undefined
    }
  }
}

export const shouldPollChildTranscript = (child: TrackedAntigravityChild): boolean =>
  !isTerminalChildState(child.state) ||
  child.needsFinalDrain ||
  (child.kind === 'swarm' &&
    (child.stoppedByRestartNotice === true || child.pendingSwarmReopen === true))

export function resetTrackedChildForWork(child: TrackedAntigravityChild): void {
  child.repliedToParent = false
  child.needsPostReplyDrain = false
  child.turnEnded = false
  child.needsFinalDrain = false
  child.finalDrainFailures = 0
  child.stoppedByRestartNotice = false
  child.pendingSwarmReopen = false
  child.killReadFailures = 0
  child.state = 'working'
}
