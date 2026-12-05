// Restored mail starts no agent, with one exception: a held worker Orca put to sleep for inactivity.
// Its mail would have woken it had Orca not restarted, so restored mail wakes it the same way. Run
// mailboxes and session addresses never qualify, so recovery still starts no coordinator, no bot
// Home chat and no person's own chat.

import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { agentSessionRecordRestValid } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-rested-at'
import { observeStructuredSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredMailboxCustody } from '../routing/structured-session-mail-target'
import type { OrchestrationDb } from '../../db/orchestration-db'

/** A worker's own mailbox: its Dispatch's, or its direct handle. */
export function isWorkerMailbox(mailboxHandle: string): boolean {
  return mailboxHandle.startsWith('dispatch:') || isStructuredWorkerHandle(mailboxHandle)
}

/** Cheapest first; the custody read is last. `custodyKnown`: the caller resolved this mailbox's
 *  custody to `sessionId` in the same synchronous step, so it is not read again. */
export function restedWorkerWakeEligible(
  mailboxHandle: string,
  sessionId: string,
  db: OrchestrationDb | null | undefined,
  custodyKnown = false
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
  if (custodyKnown) {
    return true
  }
  const custody = structuredMailboxCustody(mailboxHandle, db)
  return typeof custody === 'object' && custody.sessionId === sessionId
}
