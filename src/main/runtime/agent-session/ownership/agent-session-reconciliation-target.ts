import { isDeepStrictEqual } from 'node:util'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { encodeAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'

/** Compares what is saved: the writer's copy never holds what only memory adds. */
export function agentSessionReconciliationTargetMatches(
  current: AgentSessionRecord,
  probed: AgentSessionRecord
): boolean {
  return isDeepStrictEqual(encodeAgentSessionRecord(current), encodeAgentSessionRecord(probed))
}
