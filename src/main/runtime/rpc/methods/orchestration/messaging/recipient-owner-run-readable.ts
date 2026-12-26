import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecordReader } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { ownerRunHasReader } from './recipient-owner-selection'
import { refuseUndeliverableSessionRecipient } from './session-recipient'

/** Whether mail sent now to a Run would reach someone, by the rule a send to its chat follows. */
export function ownerRunReadableIn(
  db: OrchestrationDb,
  store: AgentSessionRecordReader | null
): (runId: string) => boolean {
  return (runId) =>
    ownerRunHasReader(
      db.runs.getRunRaw(runId),
      (sessionId) =>
        refuseUndeliverableSessionRecipient(
          { sessionId, address: formatOrcaSessionAddress(sessionId) },
          store,
          db,
          null
        ) === null
    )
}
