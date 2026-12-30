import { randomUUID } from 'node:crypto'
import type { DaemonRestartResult } from '#shared/terminal/daemon/daemon-restart-result'
import { noteOlderDaemonsKept } from '../../../daemon/observability/daemon-lifecycle-event'
import { DaemonEndpointOwnershipError } from '../../../daemon/launch/daemon-endpoint-adoption'
import {
  getDaemonLifecycleEpoch,
  getDaemonProvider
} from '../../../daemon/providers/lifecycle/daemon-provider-state'
import {
  DaemonRestartConflictError,
  type RestartOptions
} from '../../../daemon/providers/lifecycle/daemon-restart-state'

export function createDaemonRestartHandler(awaitStartupLaunch?: () => Promise<void>) {
  // The renderer confirms one opaque snapshot. A relay can change while the primary stays put.
  let pending: (RestartOptions & { token: string; epoch: number }) | undefined
  const relayRecovery = (): DaemonRestartResult => {
    pending = { token: randomUUID(), epoch: getDaemonLifecycleEpoch(), relayOnly: true }
    return { success: false, reason: 'relay-failed', relayNonce: pending.token }
  }
  const restart = async (token?: string): Promise<DaemonRestartResult> => {
    const confirmation = token === undefined ? undefined : pending
    if (
      token !== undefined &&
      (confirmation?.token !== token || confirmation.epoch !== getDaemonLifecycleEpoch())
    ) {
      return { success: false, reason: 'stale' }
    }
    try {
      const { restartDaemon } =
        await import('../../../daemon/providers/lifecycle/daemon-provider-restart')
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
        return {
          success: false,
          reason: 'confirmation-required',
          adoptedNonce: pending.token,
          ...(result.retired?.some(({ kept }) => kept) ? { olderServiceKept: true } : {})
        }
      }
      pending = undefined
      const kept = result.preserved?.length ? { olderServiceKept: true } : {}
      if (result.preserved?.length) {
        noteOlderDaemonsKept(result.preserved)
      }
      return { ...(result.status === 'restarted' ? { success: true } : relayRecovery()), ...kept }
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
  let waiting: Promise<DaemonRestartResult> | undefined
  return (_event: unknown, token?: string): Promise<DaemonRestartResult> => {
    if (token !== undefined) {
      return restart(token)
    }
    if (!waiting && awaitStartupLaunch && !getDaemonProvider()) {
      // Not in restartDaemon: the startup launch itself restarts after an elevation.
      waiting = awaitStartupLaunch()
        .catch(() => {})
        .then(() => restart())
        .finally(() => {
          waiting = undefined
        })
    }
    return waiting ?? restart()
  }
}
