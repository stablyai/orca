import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import {
  activeAntigravityFeedbackTool,
  isAntigravityStopCanceled,
  isAntigravityStopFailed,
  isAntigravityStopStillBusy,
  isAntigravitySwarmWaitTool,
  recoverAntigravityChildSubagentParent
} from './antigravity-event-rules'
import {
  antigravityRosterToSnapshots,
  recordAntigravityChildHook,
  recordAntigravitySubagentLifecycleHook
} from './antigravity-subagent-roster'
import { readAntigravityToolCall } from './antigravity-tool-fields'

/** Updates open-subagent tracking, swarm_wait child parking, helpersIdleAt, and roster from a child hook. */
export function applyAntigravityChildConversationHook(
  work: AntigravityChildWork,
  eventName: unknown,
  conversationId: string,
  hookPayload: Record<string, unknown>,
  knownRootId: string | undefined,
  parentIsDone: boolean
): void {
  if (!parentIsDone) {
    recoverAntigravityChildSubagentParent(work, hookPayload, knownRootId)
  }
  const open = (work.openSubagents ??= new Set())
  const childToolName = readAntigravityToolCall(hookPayload).toolName
  if (eventName === 'PreInvocation') {
    work.swarmWaitParkedChildren?.delete(conversationId)
  } else if (isAntigravitySwarmWaitTool(childToolName)) {
    if (eventName === 'PreToolUse') {
      ;(work.swarmWaitParkedChildren ??= new Set()).add(conversationId)
    } else if (eventName === 'PostToolUse') {
      if (readFirstString(hookPayload, ['error'])) {
        work.swarmWaitParkedChildren?.delete(conversationId)
      } else {
        ;(work.swarmWaitParkedChildren ??= new Set()).add(conversationId)
      }
    }
  }
  if (eventName === 'Stop' && !isAntigravityStopStillBusy(hookPayload)) {
    open.delete(conversationId)
    const childParkedBySwarmWait =
      work.swarmWaitParkedChildren?.delete(conversationId) === true &&
      !isAntigravityStopFailed(hookPayload) &&
      !isAntigravityStopCanceled(hookPayload)
    recordAntigravityChildHook(work, eventName, conversationId, hookPayload, {
      parkedBySwarmWait: childParkedBySwarmWait
    })
    // A parked child or parked coordinator is waiting on the board, not ending the run; opening
    // helpersIdleAt here would let OSC 7501 done settle the coordinator after the grace.
    if (
      !childParkedBySwarmWait &&
      work.swarmWaitParked !== true &&
      open.size === 0 &&
      (work.commands?.size ?? 0) === 0
    ) {
      work.helpersIdleAt = Date.now()
    } else {
      delete work.helpersIdleAt
    }
    return
  }
  open.add(conversationId)
  delete work.helpersIdleAt
  recordAntigravityChildHook(work, eventName, conversationId, hookPayload)
}

/** Normalizes root-level SubagentStart / SubagentStop lifecycle hooks into a refreshed status payload. */
export function normalizeAntigravitySubagentLifecycleEvent(
  state: HookListenerState,
  work: AntigravityChildWork,
  eventName: 'SubagentStart' | 'SubagentStop',
  paneKey: string,
  conversationId: string | undefined,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  const lastStatus = state.lastStatusByPaneKey.get(paneKey)
  if (eventName === 'SubagentStart' && conversationId) {
    work.subagentParent = conversationId
    delete work.subagentParentProvisional
  }
  const updated = recordAntigravitySubagentLifecycleHook(work, eventName, hookPayload)
  if (!updated || (eventName === 'SubagentStop' && lastStatus?.payload.state === 'done')) {
    return null
  }
  const model =
    readFirstString(hookPayload, ['model', 'modelId', 'model_id', 'modelName']) ??
    (lastStatus?.payload.agentType === 'antigravity' ? lastStatus.payload.model : undefined)
  const activeFeedback = activeAntigravityFeedbackTool(work.openFeedbackTools)
  const stateName = activeFeedback
    ? 'waiting'
    : lastStatus?.payload.state === 'waiting'
      ? 'waiting'
      : 'working'
  const cachedTool = state.lastToolByPaneKey.get(paneKey) ?? {}
  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: state.lastPromptByPaneKey.get(paneKey) ?? lastStatus?.payload.prompt ?? '',
    agentType: 'antigravity',
    ...(model ? { model } : {}),
    ...cachedTool,
    subagents: antigravityRosterToSnapshots(work.subagentRoster),
    mainAgent: lastStatus?.payload.mainAgent
  })
}
