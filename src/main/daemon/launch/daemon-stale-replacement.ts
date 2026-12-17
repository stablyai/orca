import type { DaemonPidOwner } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { trackDaemonReplaced } from '../observability/daemon-lifecycle-event'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { DaemonClient } from '../transport/client/daemon-client'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import type { LiveHandoverAttemptResult } from './daemon-live-handover'
import type { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import type { DaemonProcessHandle } from './daemon-spawner'

export type StaleDaemonReplacementDeps = {
  cleanupIdleDaemon: typeof cleanupDaemonForProtocol
}

/**
 * Replaces an idle stale/mismatched daemon, or hands over / preserves a busy one while keeping
 * one authenticated client across idle cleanup, handover, and preservation so there is no
 * zero-client self-retirement gap.
 */
export async function replaceStaleOrMismatchedDaemon(
  params: {
    runtimeDir: string
    stalePackagedBundle: boolean
    pidRecordPid?: number
    expectedOwner?: DaemonEndpointIdentity
    isCanceled?: () => boolean
    releaseAdoptionClient: () => void
    takeAdoptionClient?: () => DaemonClient | null
    preserveDaemon: (
      mode?: 'degraded-new-pty-fallback',
      connectedClient?: DaemonClient
    ) => Promise<DaemonProcessHandle>
    tryLiveHandover?: (options?: {
      incumbentIdentity?: DaemonEndpointIdentity
      incumbentPid?: number
      incumbentClient?: DaemonClient
      onIncumbentRetiring?: () => void
    }) => Promise<LiveHandoverAttemptResult>
    onIncumbentReplaced?: (identity: DaemonPidOwner | null) => void
  },
  deps: StaleDaemonReplacementDeps
): Promise<DaemonProcessHandle | null> {
  const cleanupIdle = deps.cleanupIdleDaemon
  let adoptedForCleanup: DaemonClient | undefined = params.takeAdoptionClient?.() ?? undefined
  if (!adoptedForCleanup) {
    params.releaseAdoptionClient()
  }
  const incumbentPid = adoptedForCleanup?.getDaemonIdentity()?.pid ?? params.pidRecordPid
  const replacementLabel = params.stalePackagedBundle
    ? 'launched before the current app bundle was installed'
    : 'launched from a different app path'
  try {
    const { cleaned, idleOutcome } = await cleanupIdle(
      params.runtimeDir,
      PROTOCOL_VERSION,
      params.expectedOwner ?? incumbentPid,
      {
        isCanceled: params.isCanceled,
        idleOnly: true,
        keepClientOnBusy: true,
        ...(adoptedForCleanup ? { existingClient: adoptedForCleanup } : {}),
        ...(incumbentPid !== undefined ? { observedPid: incumbentPid } : {})
      }
    )
    if (!cleaned) {
      if (idleOutcome === 'replaced') {
        if (params.expectedOwner) {
          params.onIncumbentReplaced?.(params.expectedOwner)
        }
        // A concurrent fresh daemon already claimed the endpoint while the old one retired; adopt it normally.
        console.warn('[daemon] Adopting fresh replacement daemon that claimed the endpoint')
        adoptedForCleanup?.disconnect()
        adoptedForCleanup = undefined
        return await params.preserveDaemon()
      }
      if (idleOutcome === 'retiring-timeout') {
        if (params.expectedOwner) {
          params.onIncumbentReplaced?.(params.expectedOwner)
        }
        // Daemon already acknowledged shutdownIfIdle and closed its endpoint; never hand over or preserve it.
        throw new DaemonEndpointOwnershipError(
          'Daemon replacement aborted: the retiring idle daemon did not exit in time'
        )
      }
      if (params.isCanceled?.()) {
        throw new DaemonEndpointOwnershipError('Daemon handover canceled')
      }
      const handover = await params.tryLiveHandover?.({
        incumbentIdentity: params.expectedOwner,
        incumbentPid,
        ...(adoptedForCleanup?.isConnected() ? { incumbentClient: adoptedForCleanup } : {}),
        onIncumbentRetiring: () => {
          if (params.expectedOwner) {
            params.onIncumbentReplaced?.(params.expectedOwner)
          }
        }
      })
      if (handover?.status === 'handed-over') {
        if (params.expectedOwner) {
          params.onIncumbentReplaced?.(params.expectedOwner)
        }
        return handover.handle
      }
      // Fall through only if the incumbent was proven exited before handover started; never overwrite a post-retirement staged owner.
      if (handover?.status !== 'incumbent-exited') {
        console.warn(
          `[daemon] Preserving daemon ${replacementLabel} because it is not idle or could not retire cleanly`
        )
        const preservedClient = adoptedForCleanup?.isConnected() ? adoptedForCleanup : undefined
        adoptedForCleanup = undefined
        return await params.preserveDaemon(undefined, preservedClient)
      }
    }
  } finally {
    adoptedForCleanup?.disconnect()
  }
  console.warn(
    params.stalePackagedBundle
      ? '[daemon] Replaced idle daemon launched before the current app bundle was installed'
      : '[daemon] Replaced idle daemon launched from a different app path'
  )
  // Never run unfenced killStaleDaemon() after idle retirement: a concurrent fresh daemon must be adopted, not killed.
  trackDaemonReplaced(params.stalePackagedBundle ? 'stale_bundle' : 'different_app_path', 0)
  if (params.expectedOwner) {
    params.onIncumbentReplaced?.(params.expectedOwner)
  }
  return null
}
