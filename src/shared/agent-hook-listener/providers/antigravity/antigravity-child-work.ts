import { isAgentStatusHeldOpenByChildWork } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import {
  isAntigravityStopCanceled,
  isAntigravityStopFailed,
  isAntigravityStopStillBusy,
  isAntigravitySwarmWaitTool,
  recoverAntigravityChildSubagentParent
} from './antigravity-event-rules'
import { readAntigravityToolCall } from './antigravity-tool-fields'

type PaneStatus = ReturnType<HookListenerState['lastStatusByPaneKey']['get']>

export function antigravityChildWork(
  state: HookListenerState,
  paneKey: string
): AntigravityChildWork {
  let work = state.antigravityChildWorkByPaneKey.get(paneKey)
  if (!work) {
    work = {}
    state.antigravityChildWorkByPaneKey.set(paneKey, work)
  }
  return work
}

/** What a swarm_wait tool event says about its turn; undefined when it says nothing. */
export function readSwarmWaitOutcome(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): 'parked' | 'resumed' | undefined {
  if (eventName === 'PreToolUse') {
    return 'parked'
  }
  if (eventName === 'PostToolUse') {
    // A failed or invalid swarm_wait lets the turn continue instead of parking on Stop.
    return readFirstString(hookPayload, ['error']) ? 'resumed' : 'parked'
  }
  return undefined
}

function trackChildSwarmWait(
  work: AntigravityChildWork,
  eventName: unknown,
  conversationId: string,
  hookPayload: Record<string, unknown>
): void {
  const { toolName } = readAntigravityToolCall(hookPayload)
  const outcome =
    eventName === 'PreInvocation'
      ? 'resumed'
      : isAntigravitySwarmWaitTool(toolName)
        ? readSwarmWaitOutcome(eventName, hookPayload)
        : undefined
  if (outcome === 'resumed') {
    work.swarmWaitParkedChildren?.delete(conversationId)
  } else if (outcome === 'parked') {
    ;(work.swarmWaitParkedChildren ??= new Set()).add(conversationId)
  }
}

/** Records a helper's hook as work held by its pane; it never becomes the pane's own status. */
export function trackAntigravityChildEvent(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  conversationId: string,
  hookPayload: Record<string, unknown>,
  lastStatus: PaneStatus,
  knownRootId: string | undefined
): void {
  const work = antigravityChildWork(state, paneKey)
  if (lastStatus?.payload.state !== 'done') {
    recoverAntigravityChildSubagentParent(work, hookPayload, knownRootId)
  }
  const open = (work.openSubagents ??= new Set())
  trackChildSwarmWait(work, eventName, conversationId, hookPayload)
  if (eventName !== 'Stop' || isAntigravityStopStillBusy(hookPayload)) {
    open.add(conversationId)
    delete work.helpersIdleAt
    return
  }
  open.delete(conversationId)
  const childParkedBySwarmWait =
    work.swarmWaitParkedChildren?.delete(conversationId) === true &&
    !isAntigravityStopFailed(hookPayload) &&
    !isAntigravityStopCanceled(hookPayload)
  // A parked child or parked coordinator is waiting on the board, not ending the run; opening
  // helpersIdleAt here would let OSC 7501 done settle the coordinator after the grace.
  const lastHelperFinished =
    !childParkedBySwarmWait &&
    work.swarmWaitParked !== true &&
    open.size === 0 &&
    (work.commands?.size ?? 0) === 0
  if (lastHelperFinished) {
    work.helpersIdleAt = Date.now()
  } else {
    delete work.helpersIdleAt
  }
}

/** Drops work that belonged to the conversation this pane ran before `conversationId`. */
function dropReplacedConversationWork(
  work: AntigravityChildWork,
  conversationId: string,
  lastStatus: PaneStatus
): void {
  if (work.subagentParent && conversationId !== work.subagentParent) {
    delete work.subagentParent
    delete work.subagentParentProvisional
    delete work.openSubagents
    delete work.swarmWaitParked
    delete work.swarmWaitParkedChildren
    delete work.openFeedbackTools
    return
  }
  const lastConversationId =
    lastStatus?.payload.agentType === 'antigravity' ? lastStatus.providerSession?.id : undefined
  if (work.openFeedbackTools && lastConversationId && conversationId !== lastConversationId) {
    delete work.openFeedbackTools
  }
}

/** Matches the pane's helper work to the root conversation that just reported. */
export function reconcileAntigravityRootConversation(
  state: HookListenerState,
  paneKey: string,
  conversationId: string,
  lastStatus: PaneStatus
): void {
  const existingWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  if (existingWork) {
    dropReplacedConversationWork(existingWork, conversationId, lastStatus)
  }
  // Recover helper ownership across restarts when the restored row was held open by subagents.
  if (
    !existingWork?.subagentParent &&
    lastStatus?.payload.agentType === 'antigravity' &&
    lastStatus.providerSession?.id === conversationId &&
    lastStatus.payload.workingMode !== 'monitoring' &&
    isAgentStatusHeldOpenByChildWork(lastStatus.payload)
  ) {
    claimAntigravitySubagentParent(state, paneKey, conversationId)
  }
}

export function claimAntigravitySubagentParent(
  state: HookListenerState,
  paneKey: string,
  conversationId: string
): void {
  const work = antigravityChildWork(state, paneKey)
  work.subagentParent = conversationId
  delete work.subagentParentProvisional
}
