import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork } from '../../listener-event'
import {
  isAntigravityStopCanceled,
  isAntigravityStopFailed,
  isAntigravityStopStillBusy
} from './antigravity-event-rules'

export type AntigravityRunState = {
  stateName: 'working' | 'waiting' | 'done'
  /** The Stop ended the parent's turn but not the run. */
  stopContinuesRun: boolean
  heldOpenBy?: 'helpers' | 'commands'
  outcome?: 'failure' | 'cancellation'
}

// A tool's own quota error can appear inside a failed Stop. Only the model's refusal ends a busy turn.
const modelQuotaStop =
  /^generating and executing: RESOURCE_EXHAUSTED \(code 429\): Quota exhausted for this model\. Your quota will reset after \d+h\.$/

function readAntigravityStop(
  hookPayload: Record<string, unknown>,
  childWork: AntigravityChildWork | undefined
): AntigravityRunState {
  const stillBusy = isAntigravityStopStillBusy(hookPayload)
  const failed = isAntigravityStopFailed(hookPayload)
  const canceled = isAntigravityStopCanceled(hookPayload)
  // swarm_wait ends the coordinator's turn via TERMINAL_CUSTOM_HOOK while waiting for swarm posts;
  // it can report fullyIdle=true even though the swarm is not finished.
  const parkedBySwarmWait = childWork?.swarmWaitParked === true && !failed && !canceled
  if (!stillBusy && !parkedBySwarmWait) {
    return {
      stateName: 'done',
      stopContinuesRun: false,
      outcome: failed ? 'failure' : canceled ? 'cancellation' : undefined
    }
  }
  const working = { stateName: 'working', stopContinuesRun: true } as const
  if (failed) {
    return childWork?.commands?.size &&
      !childWork.subagentParent &&
      !childWork.openSubagents?.size &&
      modelQuotaStop.test(readFirstString(hookPayload, ['error']) ?? '')
      ? { ...working, heldOpenBy: 'commands', outcome: 'failure' }
      : working
  }
  // agy ends the parent's turn with fullyIdle=false while its helpers run, or on swarm_wait while
  // parked for swarm posts; either way helpers hold the pane open.
  if (parkedBySwarmWait || childWork?.subagentParent !== undefined) {
    return { ...working, heldOpenBy: 'helpers' }
  }
  // A backgrounded command holds it the same way, as monitoring so silence can still bound it.
  return (childWork?.commands?.size ?? 0) > 0 ? { ...working, heldOpenBy: 'commands' } : working
}

/** The pane state a root event reports, or null for an event that says nothing about it. */
export function readAntigravityRunState(
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  childWork: AntigravityChildWork | undefined,
  awaitsFeedback: boolean
): AntigravityRunState | null {
  switch (eventName) {
    case 'Stop':
      return readAntigravityStop(hookPayload, childWork)
    case 'PreInvocation':
    case 'PostInvocation':
    case 'PreToolUse':
    case 'PostToolUse':
      return { stateName: awaitsFeedback ? 'waiting' : 'working', stopContinuesRun: false }
    default:
      return null
  }
}
