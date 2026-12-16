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
        relayOnly?: boolean
        confirmedDaemon?: DaemonEndpointIdentity
        confirmedRelay?: DaemonEndpointIdentity
        confirmedRetired?: DaemonEndpointIdentity
      }
    | undefined
  const relayRecovery = (): DaemonRestartResult => {
    pending = { token: randomUUID(), epoch: getDaemonLifecycleEpoch(), relayOnly: true }
    return { success: false, reason: 'relay-failed', relayNonce: pending.token }
  }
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
          relayOnly: confirmation?.relayOnly,
          confirmedDaemon: confirmation?.relayOnly ? undefined : result.adopted,
          confirmedRetired: result.retired,
          confirmedRelay: result.adoptedRelay
        }
        return { success: false, reason: 'confirmation-required', adoptedNonce: pending.token }
      }
      pending = undefined
      return result.status === 'restarted' ? { success: true } : relayRecovery()
    } catch (err) {
      if (confirmation?.relayOnly) {
        return relayRecovery()
      }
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
