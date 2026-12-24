import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import { carryPassiveWaitReason } from '../../../shared/agent-status/lifecycle/passive-wait-carry'
import type { EnrichedAgentHookEventPayload } from './server-types'

/** Terminal bytes omit hook-only facts; keep them only while the row's state and agent still match. */
export function withCarriedRowFacts(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: ParsedAgentStatusPayload,
  startsRun: boolean
): ParsedAgentStatusPayload {
  const sameAgent =
    !payload.agentType ||
    payload.agentType === 'unknown' ||
    payload.agentType === previous?.payload.agentType
  const mainAgent =
    payload.mainAgent ??
    (previous?.payload.state === payload.state && sameAgent
      ? previous.payload.mainAgent
      : undefined)
  const passiveWaitReason =
    previous && !startsRun
      ? carryPassiveWaitReason(
          { ...previous.payload, restoredUnconfirmed: previous.restoredUnconfirmed },
          payload
        )
      : undefined
  return {
    ...payload,
    ...(mainAgent ? { mainAgent } : {}),
    ...(passiveWaitReason ? { passiveWaitReason } : {})
  }
}
