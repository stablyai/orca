import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationEntryCaller } from '../../addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../orchestration-error'

const NO_EFFECTS = { effectsApplied: false } as const

/**
 * On the host a call from a worker on another host is relayed to (`teammateFrom`): only the paired
 * Orca coordinating the Run here names that worker, never one of this host's own, and the call acts
 * only on this Run's workers. Returns that Run.
 */
export function admitRelayedTeammate(
  db: OrchestrationDb,
  caller: OrchestrationEntryCaller | undefined,
  teammateFrom: string,
  dispatchIds: readonly string[]
): string {
  const named = teammateFrom.startsWith('dispatch:') ? teammateFrom.slice('dispatch:'.length) : ''
  if (
    caller?.kind !== 'peer' ||
    !/^[^\s:]{1,128}$/.test(named) ||
    db.dispatches.getDispatchContextById(named)
  ) {
    throw new OrchestrationError(
      'forbidden',
      'Only the Run coordinator relays a call from a worker on another host to a worker here. Nothing was sent.',
      NO_EFFECTS
    )
  }
  for (const id of dispatchIds) {
    if (db.dispatches.getDispatchContextById(id)?.run_id !== caller.peerRun.run_id) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Dispatch ${id} was not found.`,
        NO_EFFECTS
      )
    }
  }
  return caller.peerRun.run_id
}
