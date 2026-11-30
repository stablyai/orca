// A session's own background job waking that session, sent as Orca's background-wake sender.
import {
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { isBackgroundWakeSender } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { isDispatchMutationMessageType } from '../../../../../shared/rpc-contract/orchestration/orchestration-params'
import type { OrchestrationSessionCaller } from '../../addressing/orchestration-caller-identity'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'

/** A send that may go as the background-wake sender: never a report, and only to the caller's own
 *  chat, the Run it coordinates, or its own Dispatch. Anything else keeps the caller's own name. */
export function isOwnBackgroundWakeSend(
  params: { from?: unknown; to?: unknown; type?: unknown },
  caller: OrchestrationSessionCaller,
  db: OrchestrationDb
): boolean {
  const { from, to, type } = params
  if (typeof from !== 'string' || !isBackgroundWakeSender(from) || typeof to !== 'string') {
    return false
  }
  if (isDispatchMutationMessageType(typeof type === 'string' ? type : undefined)) {
    return false
  }
  const isCaller = (sessionId: OrcaSessionId | null) =>
    sessionId !== null && canonicalOrcaSessionId(sessionId) === caller.orcaSessionId
  if (to.startsWith('run:')) {
    const run = db.getRun(to.slice('run:'.length))
    return run !== undefined && isCaller(currentRunCoordinatorOrcaSessionId(run))
  }
  if (to.startsWith('dispatch:')) {
    const own = db.getActiveDispatchForIdentity(caller.address, caller.paneKey ?? undefined)
    return own?.id === to.slice('dispatch:'.length)
  }
  return isCaller(parseOrcaSessionAddress(to))
}
