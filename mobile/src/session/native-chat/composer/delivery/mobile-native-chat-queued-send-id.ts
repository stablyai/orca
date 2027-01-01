import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  parseAgentSessionOperationTimestamp
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { structuredSessionOperationId } from '../../agent-session/structured-session-operation-id'

/** A queued message's id says when it was sent. Past a day its computer refuses it, and the message waits for a tap. */
export function queuedSendIdStands(id: string | undefined): id is string {
  const sentAt = id === undefined ? null : parseAgentSessionOperationTimestamp(id)
  return sentAt !== null && Date.now() - sentAt < AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS
}

export const standingQueuedSendId = (id: string | undefined): string =>
  queuedSendIdStands(id) ? id : structuredSessionOperationId()
