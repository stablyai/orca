import { getStructuredLaunchStateBySessionId } from './structured-agent-session-launch-state-store'
import { readStructuredAgentLaunchRecord } from './structured-agent-session-launch-persistence'

/** Read failure time from memory or persisted record; undefined before failure or for older records without timestamps. */
export function getStructuredAgentSessionLaunchFailedAt(sessionId: string): number | undefined {
  return (
    getStructuredLaunchStateBySessionId(sessionId)?.callers.failedAt ??
    readStructuredAgentLaunchRecord(sessionId)?.failedAt
  )
}
