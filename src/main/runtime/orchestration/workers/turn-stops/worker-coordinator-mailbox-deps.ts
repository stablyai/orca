import type { OrchestrationDb } from '../../db/orchestration-db'
import { structuredMailboxCustody } from '../../mailbox/routing/structured-session-mail-target'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** How a turn-stop report finds the coordinator behind a mailbox: a chat first, then a terminal. */
export function coordinatorMailboxDeps(
  getDb: () => OrchestrationDb | null,
  resolveTerminal: (mailbox: string) => object | null
): Pick<WorkerTurnStopReportDeps, 'isChatMailbox' | 'liveCoordinator'> {
  return {
    isChatMailbox: (mailbox) => typeof structuredMailboxCustody(mailbox, getDb()) === 'object',
    liveCoordinator: (mailbox) => {
      const custody = structuredMailboxCustody(mailbox, getDb())
      if (typeof custody === 'object') {
        return custody
      }
      return resolveTerminal(mailbox) && { sessionId: null }
    }
  }
}
