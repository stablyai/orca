// What the idle sweep reads of a conversation's custody, and the stop it makes.

import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionStopEnding } from './structured-agent-session-host-stop-event'
import type { StructuredAgentSessionOpenDispatchHold } from './structured-agent-session-idle-sweep'

export function idleSweepCustody(
  deps: () => Pick<StructuredAgentSessionHostDeps, 'store' | 'openDispatchHold' | 'hasOpenDispatch'>
) {
  return {
    /** A host without the sweep's reading holds on any open Dispatch, as before. */
    openDispatchHold: (sessionId: string): StructuredAgentSessionOpenDispatchHold => {
      const record = deps().store.getConversation(sessionId)
      if (record === null) {
        return 'none'
      }
      const { openDispatchHold: hold, hasOpenDispatch: open } = deps()
      return hold ? hold(record) : open?.(record) === true ? 'holds' : 'none'
    },
    admittedSendCount: (sessionId: string): number => deps().store.admittedSendCount(sessionId)
  }
}

/** Host eviction is reportable interruption, not personal cancellation; the chat then sleeps. A
 *  guarded stop is decided at the instant the child would be marked closing. */
export function idleRestEnding(onlyIf?: () => boolean): StructuredAgentSessionStopEnding {
  return { cause: 'evict', resting: true, restMark: 'inactivity', ...(onlyIf ? { onlyIf } : {}) }
}
