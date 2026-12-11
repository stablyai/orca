/** Whether a Run still has a reader that mail sent now would reach: a pane coordinator, or a live chat. */
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { AgentSessionRecordReader } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  refuseUndeliverableSessionRecipient,
  type TerminalAgentRecipient
} from './session-recipient'

export function ownerRunReadableIn(
  db: OrchestrationDb,
  sessionStore: AgentSessionRecordReader | null,
  terminal: TerminalAgentRecipient
): (runId: string) => boolean {
  return (runId) => {
    const run = db.getRun(runId)
    if (!run) {
      return false
    }
    if (run.coordinator_pane_key !== null) {
      return true
    }
    const coordinator = currentRunCoordinatorOrcaSessionId(run)
    return (
      coordinator !== null &&
      refuseUndeliverableSessionRecipient(
        { sessionId: coordinator, address: formatOrcaSessionAddress(coordinator) },
        sessionStore,
        db,
        terminal
      ) === null
    )
  }
}
