// Restored mail starts no agent, with one exception: a held worker Orca put to sleep for inactivity.
// Its mail would have woken it had Orca not restarted, so restored mail wakes it the same way. Only
// a structured worker's custody qualifies: a Run, a session address and a Dispatch handed to a chat
// never do, so recovery still starts no coordinator, no bot Home chat and no person's own chat.

import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { agentSessionRecordRestValid } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-rested-at'
import { observeStructuredSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerMailboxCustody } from '../routing/structured-session-mail-target'
import type { OrchestrationDb } from '../../db/orchestration-db'

/** A mailbox a worker may hold: a Dispatch's (a chat's too) or a worker handle; the worker-only
 *  custody read decides whose. */
export function isWorkerMailbox(mailboxHandle: string): boolean {
  return mailboxHandle.startsWith('dispatch:') || isStructuredWorkerHandle(mailboxHandle)
}

/** Cheapest first; the custody read is last, and always the worker-only one: a caller's own
 *  custody answer may name a chat that holds a Dispatch. */
export function restedWorkerWakeEligible(
  mailboxHandle: string,
  sessionId: string,
  db: OrchestrationDb | null | undefined
): boolean {
  if (!isWorkerMailbox(mailboxHandle) || isHostShuttingDown()) {
    return false
  }
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getRecord(sessionId)
  if (!record || !agentSessionRecordRestValid(record)) {
    return false
  }
  if (observeStructuredSession(sessionId).status !== 'exited') {
    return false
  }
  const custody = structuredWorkerMailboxCustody(mailboxHandle, db)
  return typeof custody === 'object' && custody.sessionId === sessionId
}
