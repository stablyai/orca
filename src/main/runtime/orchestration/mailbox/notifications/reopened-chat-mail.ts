import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { runsCoordinatedBy } from '../../db/bot-requests/bot-request-sender-pending'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'

/** A deliberate reopen restores the chat's existing mail routes, including the Runs it coordinates. */
export function deliverReopenedChatMail(
  runtime: Pick<OrcaRuntimeService, 'notifyMessageArrived' | 'getOrchestrationDb'>,
  sessionId: string
): void {
  if (!isOrcaSessionId(sessionId)) {
    return
  }
  const ids = [...new Set([canonicalOrcaSessionId(sessionId), sessionId])]
  for (const id of ids) {
    runtime.notifyMessageArrived(formatOrcaSessionAddress(id))
  }
  for (const run of runsCoordinatedBy(runtime.getOrchestrationDb(), ids)) {
    runtime.notifyMessageArrived(`run:${run}`)
  }
}
