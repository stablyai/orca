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

/** Item mail is still in the original outbox. Start its existing serialized sender. */
export function redriveReopenedRunChatItems(
  runtime: Pick<OrcaRuntimeService, 'botRunChatCloser' | 'botItems'>,
  sessionId: string
): void {
  const closer = runtime.botRunChatCloser
  if (!closer || !isOrcaSessionId(sessionId)) {
    return
  }
  void closer
    .retirementOf(canonicalOrcaSessionId(sessionId))
    .then(async (cause) => {
      if (cause === 'automatic') {
        await runtime.botItems.sendOwedMail()
      }
    })
    .catch((error: unknown) => console.warn('[bots] could not redrive reopened item mail', error))
}
