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

const FEEDBACK_KEY_TAG = /:(?:id|step|tool):/

function isOwnCommandKey(key: string, conversationId: string): boolean {
  const separator = key.lastIndexOf(':')
  return separator !== -1 && key.slice(0, separator) === conversationId
}

function pruneForeignCommands(work: AntigravityChildWork, conversationId: string): boolean {
  const commands = work.commands
  if (!commands) {
    return false
  }
  let removed = false
  for (const key of commands) {
    if (!isOwnCommandKey(key, conversationId)) {
      commands.delete(key)
      removed = true
    }
  }
  if (commands.size === 0) {
    delete work.commands
  }
  return removed
}

function pruneForeignFeedbackTools(
  work: AntigravityChildWork,
  conversationId: string,
  dropUnowned: boolean
): boolean {
  const open = work.openFeedbackTools
  if (!open) {
    return false
  }
  let removed = false
  for (const key of open.keys()) {
    const tag = FEEDBACK_KEY_TAG.exec(key)
    const foreign =
      (tag !== null && tag.index > 0 && key.slice(0, tag.index) !== conversationId) ||
      (dropUnowned && key.startsWith(':'))
    if (foreign) {
      open.delete(key)
      removed = true
    }
  }
  if (open.size === 0) {
    delete work.openFeedbackTools
  }
  return removed
}

/** Drops work that belonged to the conversation this pane ran before `conversationId`. */
function dropReplacedConversationWork(
  work: AntigravityChildWork,
  conversationId: string,
  lastStatus: PaneStatus
): void {
  const lastConversationId =
    lastStatus?.payload.agentType === 'antigravity' ? lastStatus.providerSession?.id : undefined
  const ownerConversationId = work.subagentParent ?? lastConversationId
  const replacedOwner = ownerConversationId !== undefined && conversationId !== ownerConversationId
  const removedForeignCommand = pruneForeignCommands(work, conversationId)
  const removedForeignFeedback = pruneForeignFeedbackTools(work, conversationId, replacedOwner)
  if (
    replacedOwner ||
    (ownerConversationId === undefined && (removedForeignCommand || removedForeignFeedback))
  ) {
    delete work.subagentParent
    delete work.subagentParentProvisional
    delete work.openSubagents
    delete work.helpersIdleAt
    delete work.swarmWaitParked
    delete work.swarmWaitParkedChildren
  }
}

/** Matches the pane's helper work to the root conversation that just reported. */
export function reconcileAntigravityRootConversation(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  conversationId: string,
  lastStatus: PaneStatus
): void {
  const existingWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  // A replaced conversation's command can end late, so a completion never switches the root.
  if (existingWork && eventName !== 'PostToolUse') {
    dropReplacedConversationWork(existingWork, conversationId, lastStatus)
    if (Object.keys(existingWork).length === 0) {
      state.antigravityChildWorkByPaneKey.delete(paneKey)
    }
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
