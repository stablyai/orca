import { DaemonClient } from '../transport/client/daemon-client'
import type {
  CompleteHandoverRetirementResult,
  ExportHandoverStateResult
} from '../protocol/daemon-handover-protocol'
import {
  PROTOCOL_VERSION,
  RUST_PTY_HANDOVER_PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import {
  confirmHandoverIncumbentExited,
  describeHandoverDeclineReason,
  liveHandoverDeclineReason,
  logKeepingRunningDaemon
} from './daemon-live-handover-gate'
import { moveChatDaemonAside } from './daemon-move-aside'
import * as adoption from './daemon-endpoint-adoption'
import {
  abortExportedHandover,
  rebindCanonicalEndpoint,
  reportHandoverSucceeded,
  requestHandoverImport,
  sameProtocolFailureDetail,
  sameProtocolIncumbentDeclineReason,
  stagingEndpointsFor,
  trackExportDeclined,
  trackHandover,
  tryRecoverAmbiguousSameProtocolHandover
} from './daemon-live-handover-rebind'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import type {
  AsideChatDaemon,
  DaemonProcessHandle,
  NotMovedAsideReason,
  SameProtocolHandoverAttemptFn
} from './daemon-spawner-types'
import { errorMessage } from '#shared/errors/error-message'

export { tryCrossProtocolDaemonHandover } from './daemon-cross-protocol-handover'

const INCUMBENT_EXIT_DRAIN_WAIT_MS = 2_500
const timeouts = { connectTimeoutMs: 5_000, rpcTimeoutMs: 15_000 }

export function createSameProtocolHandoverAttempt(
  params: Omit<
    Parameters<typeof trySameProtocolDaemonHandover>[0],
    | 'incumbentIdentity'
    | 'incumbentPid'
    | 'incumbentClient'
    | 'onIncumbentExitedBeforeConnect'
    | 'onIncumbentRetiring'
    | 'onMovedAside'
  > & { leaseHandle: (handle: DaemonProcessHandle) => Promise<DaemonProcessHandle> }
): SameProtocolHandoverAttemptFn {
  return async (options) => {
    let incumbentExited = false
    let movedAside: AsideChatDaemon | undefined
    const handle = await trySameProtocolDaemonHandover({
      ...params,
      incumbentIdentity: options?.incumbentIdentity,
      ...(options?.incumbentPid !== undefined ? { incumbentPid: options.incumbentPid } : {}),
      ...(options?.incumbentClient ? { incumbentClient: options.incumbentClient } : {}),
      onIncumbentExitedBeforeConnect: () => {
        incumbentExited = true
      },
      onMovedAside: (aside) => {
        movedAside = aside
      },
      onIncumbentRetiring: options?.onIncumbentRetiring
    })
    if (movedAside) {
      return { status: 'moved-aside', aside: movedAside }
    }
    if (!handle) {
      return incumbentExited ? { status: 'incumbent-exited' } : { status: 'declined' }
    }
    const releaseStagingLease = adoption.takeDaemonAdoptionLeaseRelease(handle)
    try {
      return { status: 'handed-over', handle: await params.leaseHandle(handle) }
    } finally {
      releaseStagingLease?.()
    }
  }
}

type StagedDaemonLaunchFn = (
  stagingSocketPath: string,
  stagingTokenPath: string,
  stagingPidPath: string,
  options?: { incumbentIdentity?: DaemonEndpointIdentity | null }
) => Promise<DaemonProcessHandle | null>

/**
 * Moves all live Rust-backed PTY sessions from a stale same-protocol daemon into a freshly
 * staged daemon from the current bundle, retires the stale daemon cleanly, and rebinds the
 * canonical endpoint. Returns null if handover cannot complete safely (leaving incumbent intact).
 */
export async function trySameProtocolDaemonHandover(params: {
  runtimeDir: string
  socketPath: string
  tokenPath: string
  pidPath: string
  protocolVersion?: number
  incumbentIdentity?: DaemonEndpointIdentity
  incumbentPid?: number
  /** Reuse a connected adoption client so busy-to-handover/preservation has no zero-client gap. */
  incumbentClient?: DaemonClient
  onIncumbentExitedBeforeConnect?: () => void
  onIncumbentRetiring?: () => void
  /** Only app startup scans for older daemons, so only it may leave one at the other address. */
  mayMoveAside?: boolean
  hasLaunchSlot?: () => Promise<boolean>
  onMovedAside?: (aside: AsideChatDaemon) => void
  launchStaged: StagedDaemonLaunchFn
}): Promise<DaemonProcessHandle | null> {
  const { runtimeDir, socketPath, tokenPath, pidPath } = params
  const protocolVersion = params.protocolVersion ?? PROTOCOL_VERSION
  const borrowedIncumbent =
    params.incumbentClient &&
    params.incumbentClient.socketPath === socketPath &&
    params.incumbentClient.protocolVersion === protocolVersion &&
    params.incumbentClient.isConnected()
      ? params.incumbentClient
      : null
  let observedIncumbentPid =
    params.incumbentIdentity?.pid ??
    params.incumbentPid ??
    borrowedIncumbent?.getDaemonIdentity()?.pid
  const confirmIncumbentExited = (): Promise<boolean> =>
    confirmHandoverIncumbentExited({
      socketPath,
      pidPath,
      incumbentPid: observedIncumbentPid,
      timeoutMs: INCUMBENT_EXIT_DRAIN_WAIT_MS,
      onExited: params.onIncumbentExitedBeforeConnect
    })
  const declineReason = await liveHandoverDeclineReason('same-protocol', {
    runtimeDir,
    daemonPidPath: pidPath
  })
  if (declineReason) {
    // On Linux, an idle daemon that already retired unlinks its PID/host files, causing a scope decline before connect.
    if (borrowedIncumbent?.isConnected() || !(await confirmIncumbentExited())) {
      logKeepingRunningDaemon(declineReason)
    }
    return null
  }
  if (protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION) {
    logKeepingRunningDaemon(`protocol v${protocolVersion} does not support live handover`)
    return null
  }
  const {
    stagingSocket,
    stagingTokenPath,
    stagingPidPath,
    ensureStagingSocketDir,
    cleanupStaging
  } = stagingEndpointsFor(runtimeDir, socketPath)
  const canonicalTarget = { socketPath, tokenPath, pidPath }
  const incumbent = borrowedIncumbent ?? new DaemonClient({ ...canonicalTarget, protocolVersion })
  let stagedHandle: DaemonProcessHandle | null = null
  let stagedClient: DaemonClient | null = null
  let exportedBundlePath: string | null = null
  let importAmbiguous = false
  let incumbentRetired = false
  let rebound = false
  let incumbentConnected = false
  let exportDirty = false
  let notMoved: NotMovedAsideReason | undefined
  let stage: 'connect' | 'staged_launch' | 'export' | 'import' | 'rebind' = 'connect'

  const keepBorrowedIncumbent = (): boolean =>
    Boolean(
      borrowedIncumbent &&
      !rebound &&
      !incumbentRetired &&
      !importAmbiguous &&
      !exportDirty &&
      borrowedIncumbent.isConnected()
    )

  const abortStaged = async (shutdownStaged = true): Promise<void> => {
    if (!keepBorrowedIncumbent()) {
      incumbent.disconnect()
    }
    stagedClient?.disconnect()
    adoption.releaseDaemonAdoptionLease(stagedHandle)
    if (shutdownStaged) {
      await stagedHandle?.shutdown().catch(() => {})
      await cleanupStaging()
    }
  }

  try {
    await incumbent.ensureConnectedWithin(timeouts.connectTimeoutMs)
    incumbentConnected = true
    observedIncumbentPid ??= incumbent.getDaemonIdentity()?.pid
    const connectedDecline = sameProtocolIncumbentDeclineReason(
      incumbent,
      params.incumbentIdentity ?? observedIncumbentPid
    )
    if (connectedDecline) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(connectedDecline))
      if (
        !borrowedIncumbent ||
        connectedDecline === 'endpoint is already owned by a replacement daemon'
      ) {
        incumbent.disconnect()
      }
      return null
    }
    const moved = params.mayMoveAside
      ? await moveChatDaemonAside(runtimeDir, incumbent, params.hasLaunchSlot)
      : null
    notMoved = moved?.reason
    if (moved?.aside) {
      incumbent.disconnect()
      params.onMovedAside?.(moved.aside)
      return null
    }
    stage = 'staged_launch'
    await ensureStagingSocketDir()
    stagedHandle = await params.launchStaged(stagingSocket, stagingTokenPath, stagingPidPath, {
      incumbentIdentity: incumbent.getDaemonIdentity()
    })
    if (!stagedHandle) {
      logKeepingRunningDaemon('staged daemon failed to start')
      trackHandover('fallback_node', 'staged_launch_failed')
      await abortStaged()
      return null
    }
    stage = 'connect'
    stagedClient = new DaemonClient({
      socketPath: stagingSocket,
      tokenPath: stagingTokenPath,
      protocolVersion
    })
    await stagedClient.ensureConnectedWithin(timeouts.connectTimeoutMs)

    stage = 'export'
    exportDirty = true
    const exported = await incumbent.request<ExportHandoverStateResult>(
      'exportHandoverState',
      undefined,
      timeouts.rpcTimeoutMs
    )
    if (!exported?.ok) {
      exportDirty = false
      logKeepingRunningDaemon(describeHandoverDeclineReason(exported?.reason))
      trackExportDeclined(exported?.reason, notMoved)
      await abortStaged()
      return null
    }
    exportedBundlePath = exported.bundlePath

    stage = 'import'
    const importOutcome = await requestHandoverImport(stagedClient, exported, timeouts)
    if (importOutcome.status !== 'imported') {
      importAmbiguous = importOutcome.status === 'ambiguous'
      throw importOutcome.error
    }
    exportedBundlePath = null
    if (importOutcome.importedCount > 0) {
      stagedHandle.inheritedSessions = true
    }

    incumbentRetired = true
    const retireReply = await incumbent
      .request<CompleteHandoverRetirementResult>('completeHandoverRetirement', undefined, 5_000)
      .catch(() => null)
    if (retireReply?.retiring === true) {
      params.onIncumbentRetiring?.()
    }
    incumbent.disconnect()

    stage = 'rebind'
    await rebindCanonicalEndpoint(stagedClient, canonicalTarget)
    rebound = true
    await cleanupStaging()
    stagedClient.disconnect()
    reportHandoverSucceeded(importOutcome)
    return stagedHandle
  } catch (error) {
    // Ambiguous ack recovery: finish retiring incumbent and rebind if staged already adopted sessions.
    if (
      importAmbiguous &&
      stagedClient &&
      stagedHandle &&
      !rebound &&
      (await tryRecoverAmbiguousSameProtocolHandover({
        incumbent,
        stagedClient,
        target: canonicalTarget,
        cleanupStaging,
        exportedBundlePath,
        onIncumbentRetiring: () => {
          incumbentRetired = true
          exportedBundlePath = null
        },
        onIncumbentRetirementAccepted: () => {
          params.onIncumbentRetiring?.()
        }
      }))
    ) {
      stagedHandle.inheritedSessions = true
      return stagedHandle
    }
    // Snapshot before abortStaged() because abortStaged() disconnects non-borrowed incumbents.
    const incumbentLostBeforeAbort = !incumbentConnected || !incumbent.isConnected()
    const exportAborted = await abortExportedHandover(
      incumbent,
      exportedBundlePath,
      importAmbiguous,
      exportDirty && !incumbentRetired && !importAmbiguous
    )
    if (exportAborted) {
      exportDirty = false
    }
    await abortStaged(!rebound && !incumbentRetired && !importAmbiguous)
    if (
      !rebound &&
      !incumbentRetired &&
      !importAmbiguous &&
      incumbentLostBeforeAbort &&
      (await confirmIncumbentExited())
    ) {
      incumbent.disconnect()
      return null
    }
    logKeepingRunningDaemon(errorMessage(error))
    trackHandover('fallback_node', sameProtocolFailureDetail(error, stage, notMoved))
    return null
  }
}
