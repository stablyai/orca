import type { OrchestrationDb } from '../../db/orchestration-db'
import { structuredMailboxCustody } from '../../mailbox/routing/structured-session-mail-target'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** Who reads a coordinator mailbox now: a chat, a terminal, or nobody. */
export function coordinatorMailboxDeps(
  getDb: () => OrchestrationDb | null,
  resolveTerminal: (mailbox: string) => object | null
): Required<Pick<WorkerTurnStopReportDeps, 'isChatMailbox' | 'liveCoordinator'>> {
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
