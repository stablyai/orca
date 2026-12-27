import { ANTIGRAVITY_QUOTA_WORDS } from '../../../agent-accounts/antigravity/antigravity-quota-words'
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
  const commandsHold =
    childWork?.subagentParent === undefined && (childWork?.commands?.size ?? 0) > 0
  if (failed) {
    // Any other error can be one agy goes on from; out of quota it has given up on the turn.
    return commandsHold &&
      ANTIGRAVITY_QUOTA_WORDS.test(readFirstString(hookPayload, ['error']) ?? '')
      ? { ...working, heldOpenBy: 'commands', outcome: 'failure' }
      : working
  }
  // agy ends the parent's turn with fullyIdle=false while its helpers run, or on swarm_wait while
  // parked for swarm posts; either way helpers hold the pane open.
  if (parkedBySwarmWait || childWork?.subagentParent !== undefined) {
    return { ...working, heldOpenBy: 'helpers' }
  }
  // A backgrounded command holds it the same way, as monitoring so silence can still bound it.
  return commandsHold ? { ...working, heldOpenBy: 'commands' } : working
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
