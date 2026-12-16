import { randomUUID } from 'node:crypto'
import type { DaemonRestartResult } from '../../../../shared/terminal/daemon/daemon-restart-result'
import { DaemonEndpointOwnershipError } from '../../../daemon/launch/daemon-endpoint-adoption'
import type { DaemonEndpointIdentity } from '../../../daemon/protocol/daemon-hello-protocol'
import { getDaemonLifecycleEpoch } from '../../../daemon/providers/lifecycle/daemon-provider-state'
import { DaemonRestartConflictError } from '../../../daemon/providers/lifecycle/daemon-restart-state'
import { restartDaemon } from '../../../daemon/providers/lifecycle/daemon-provider-restart'

export function createDaemonRestartHandler() {
  // The renderer confirms one opaque snapshot. A relay can change while the primary stays put.
  let pending:
    | {
        token: string
        epoch: number
        confirmedDaemon: DaemonEndpointIdentity
        confirmedRelay?: DaemonEndpointIdentity
      }
    | undefined
  return async (_event: unknown, token?: string): Promise<DaemonRestartResult> => {
    const confirmation = token === undefined ? undefined : pending
    if (
      token !== undefined &&
      (confirmation?.token !== token || confirmation.epoch !== getDaemonLifecycleEpoch())
    ) {
      return { success: false, reason: 'stale' }
    }
    try {
      const result = await restartDaemon(confirmation)
      if (result.status === 'confirmation-required') {
        pending = {
          token: randomUUID(),
          epoch: getDaemonLifecycleEpoch(),
          confirmedDaemon: result.adopted,
          confirmedRelay: result.adoptedRelay
        }
        return { success: false, reason: 'confirmation-required', adoptedNonce: pending.token }
      }
      pending = undefined
      return result.status === 'restarted'
        ? { success: true }
        : { success: false, reason: result.status === 'stale' ? 'stale' : 'failed' }
    } catch (err) {
      if (
        err instanceof DaemonEndpointOwnershipError ||
        err instanceof DaemonRestartConflictError
      ) {
        pending = undefined
        return { success: false, reason: 'stale' }
      }
      console.error('[pty:management] restart failed', err)
      return { success: false, reason: 'failed' }
    }
  }
}
