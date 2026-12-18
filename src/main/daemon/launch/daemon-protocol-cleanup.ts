import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonHelloTimeoutError } from '../transport/client/daemon-client-hello-handshake'
import * as adoption from './daemon-endpoint-adoption'
import * as exitWait from './daemon-endpoint-exit-wait'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import type { IdleDaemonCleanupOutcome, OrphanedDaemonCleanupResult } from './daemon-spawner-types'
export type { IdleDaemonCleanupOutcome, OrphanedDaemonCleanupResult }
import { killStaleDaemon } from './daemon-stale-kill'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import { DaemonConnectionLostError } from '../protocol/daemon-errors'
import * as probes from './daemon-cleanup-probes'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { countLiveDaemonSessions, type ListSessionsResult } from '../protocol/daemon-rpc-contract'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from './daemon-shutdown-deadline'

// Exceed the daemon's own shutdown deadline so an idle retiring daemon that hits its deadline finishes exiting first.
const DAEMON_IDLE_RETIRE_WAIT_MS = DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000
// Covers DaemonServerLifecycle.SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS (1_000ms) plus listener close slack.
const IDLE_RETIRE_LISTENER_DRAIN_MS = 1_500
const IDLE_SHUTDOWN_RETRY_DELAY_MS = 50
const IDLE_ERROR_EXIT_WAIT_MS = 2_500

export async function cleanupDaemonForProtocol(
  runtimeDir: string,
  protocolVersion: number,
  /** Targeted stops require an authenticated match. */
  expectedOwner?: number | DaemonEndpointIdentity,
  options?: probes.CleanupDaemonForProtocolOptions
): Promise<OrphanedDaemonCleanupResult> {
  const expectedOwnerPid = typeof expectedOwner === 'number' ? expectedOwner : expectedOwner?.pid
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const idleOnly = options?.idleOnly === true
  const prior = options?.existingClient
  const matches = prior?.socketPath === socketPath && prior.protocolVersion === protocolVersion
  const matchingClient = matches ? prior : null
  const reusableClient = idleOnly && matchingClient?.isConnected() ? matchingClient : null
  if (prior && prior !== reusableClient) {
    prior.disconnect()
  }
  let observedPid =
    options?.observedPid ?? expectedOwnerPid ?? matchingClient?.getDaemonIdentity()?.pid
  // Pin PID fallback, pre-v24 record cleanup, and any differing live owner before the first endpoint probe.
  const beforeProbe = !idleOnly ? await probes.readPidRecord(pidPath) : null
  if (beforeProbe && options?.onLiveOwnerObserved && expectedOwner !== undefined) {
    const differs =
      typeof expectedOwner === 'object'
        ? !sameEndpointIdentity(expectedOwner, beforeProbe.owner)
        : beforeProbe.owner.pid !== expectedOwner
    if (differs && inspectProcessLiveness(beforeProbe.owner.pid).status !== 'exited') {
      probes.safeCallback(() => options.onLiveOwnerObserved?.(beforeProbe.owner))
    }
  }
  const preProbeLegacyPid = protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION ? beforeProbe : null

  if (!reusableClient) {
    const preConnect = await probes.probePreConnectCleanupResult({
      socketPath,
      pidPath,
      idleOnly,
      idleErrorExitWaitMs: IDLE_ERROR_EXIT_WAIT_MS,
      expectedOwner,
      expectedOwnerPid,
      observedPid,
      preProbeLegacyPid,
      options
    })
    if (preConnect) {
      return preConnect
    }
  }

  // A stream timeout must never authorize PID fallback after control identified a replacement.
  const assertControlIdentity = (owner: DaemonEndpointIdentity | null): void => {
    if (
      (expectedOwnerPid !== undefined && owner?.pid !== expectedOwnerPid) ||
      (typeof expectedOwner === 'object' && (!owner || !sameEndpointIdentity(expectedOwner, owner)))
    ) {
      if (owner) {
        probes.safeCallback(() => options?.onLiveOwnerObserved?.(owner))
      }
      throw new adoption.DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
      )
    }
  }
  const client =
    reusableClient ??
    new DaemonClient({ socketPath, tokenPath, protocolVersion, assertControlIdentity })
  let killedCount = 0
  let killedRelayCount = 0
  let didRequestShutdown = false
  let shutdownAccepted = false
  let unackedShutdownVerified = false
  let shutdownTarget = typeof expectedOwner === 'object' ? expectedOwner : null
  let idleTransportFailed = false
  let keepReusableClient = false
  try {
    if (!reusableClient) {
      await client.ensureConnected()
    }
    const owner = client.getDaemonIdentity()
    observedPid ??= owner?.pid
    shutdownTarget ??= owner
    assertControlIdentity(owner)
    if (options?.isCanceled?.()) {
      throw new adoption.DaemonOperationCanceledError('Daemon cleanup canceled')
    }
    if (idleOnly) {
      let result = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
      if (result?.retiring !== true) {
        // A preceding short-lived probe client's disconnect may still be draining on the daemon.
        await new Promise((resolve) => setTimeout(resolve, IDLE_SHUTDOWN_RETRY_DELAY_MS))
        if (options?.isCanceled?.()) {
          throw new adoption.DaemonOperationCanceledError('Daemon cleanup canceled')
        }
        result = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
      }
      if (result?.retiring !== true) {
        if (options?.keepClientOnBusy && reusableClient?.isConnected()) {
          keepReusableClient = true
        }
        return { cleaned: false, killedCount: 0, idleOutcome: 'busy' }
      }
      didRequestShutdown = true
      options?.onShutdownAccepted?.()
    } else {
      const sessions: ListSessionsResult = await client
        .request<ListSessionsResult>('listSessions', undefined)
        .catch(() => ({ sessions: [] }))
      killedCount = sessions.sessions.filter((s) => s.isAlive).length
      // Ended relays kept for collection have no agent left to kill.
      killedRelayCount =
        typeof sessions.runningRelays === 'number'
          ? sessions.runningRelays
          : countLiveDaemonSessions(sessions) - killedCount

      if (options?.isCanceled?.()) {
        throw new adoption.DaemonOperationCanceledError('Daemon cleanup canceled')
      }
      if (!client.isConnected()) {
        throw new DaemonConnectionLostError('Daemon disconnected before shutdown')
      }
      options?.onShutdownRequested?.()
      didRequestShutdown = true
      try {
        await client.request('shutdown', { killSessions: true })
        shutdownAccepted = true
        probes.safeCallback(options?.onShutdownAcknowledged)
      } catch (error) {
        // A disconnect can precede the reply, but a failed write can leave every pane alive.
        ;({ shutdownAccepted } = await probes.verifyUnackedShutdownExit({
          socketPath,
          pidPath,
          observedPid,
          target: shutdownTarget,
          error,
          killedRelayCount,
          options
        }))
        unackedShutdownVerified = true
      }
    }
  } catch (error) {
    if (didRequestShutdown || options?.isCanceled?.()) {
      throw error
    }
    if (idleOnly) {
      if (!probes.isIdleCleanupDisconnectError(error)) {
        return { cleaned: false, killedCount: 0 }
      }
      idleTransportFailed = true
    } else {
      const ownedTimeout =
        error instanceof DaemonHelloTimeoutError &&
        typeof expectedOwner === 'object' &&
        options?.ownedLaunchNonce === expectedOwner.launchNonce &&
        beforeProbe &&
        sameEndpointIdentity(expectedOwner, beforeProbe.owner)
      if (expectedOwnerPid !== undefined && !ownedTimeout) {
        if (
          !options?.isCanceled?.() &&
          (options?.targetConfirmedExited === true ||
            exitWait.isTargetDaemonProcessExited(observedPid, shutdownTarget))
        ) {
          probes.safeCallback(() => options?.onTargetStopped?.({ killedRelayCount }))
        }
        // A targeted stop never kills by pid: the owner it would find may be a replacement.
        throw error instanceof adoption.DaemonEndpointOwnershipError
          ? error
          : new adoption.DaemonEndpointOwnershipError(
              'Daemon cleanup aborted: the expected daemon could not be verified'
            )
      }
      // Wedged or older daemons may need PID cleanup when RPC fails; leave the endpoint to its publisher.
      let ownerAbsent = false
      const outcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath, protocolVersion, {
        isCanceled: options?.isCanceled,
        expectedOwner: beforeProbe?.owner ?? null,
        requiredLaunchNonce: ownedTimeout ? options?.ownedLaunchNonce : undefined,
        onOwnerConfirmedAbsent: () => {
          ownerAbsent = true
        }
      })
      if (outcome.killed) {
        probes.safeCallback(options?.onShutdownAccepted)
      }
      if (
        !ownerAbsent &&
        !outcome.killed &&
        !options?.isCanceled?.() &&
        (options?.targetConfirmedExited === true ||
          exitWait.isTargetDaemonProcessExited(observedPid, shutdownTarget))
      ) {
        ownerAbsent = true
      }
      if (outcome.killed || ownerAbsent) {
        probes.safeCallback(() => options?.onTargetStopped?.({ killedRelayCount }))
      }
      if (outcome.observedLiveOwner) {
        probes.safeCallback(() => options?.onLiveOwnerObserved?.(outcome.observedLiveOwner!))
      }
      if (outcome.liveOwnerSurvived) {
        // A surviving owner prevents a replacement from publishing; do not report successful cleanup.
        throw new adoption.DaemonEndpointOwnershipError(
          'Daemon cleanup aborted: the existing daemon could not be confirmed stopped'
        )
      }
      return { cleaned: outcome.killed || ownerAbsent, killedCount, killedRelayCount }
    }
  } finally {
    if (!keepReusableClient) {
      client.disconnect()
    }
  }

  const idleRetireWaitMs = options?.idleRetireWaitMs ?? DAEMON_IDLE_RETIRE_WAIT_MS
  const onLiveOwner = options?.onLiveOwnerObserved
    ? (owner: Parameters<NonNullable<typeof options.onLiveOwnerObserved>>[0]) =>
        probes.safeCallback(() => options.onLiveOwnerObserved?.(owner))
    : undefined
  if (idleTransportFailed) {
    // Unacknowledged disconnects must not grant a listener-drain window: a live busy daemon bails out in 2 probes (~50ms).
    const waitStatus = await exitWait.waitForDaemonEndpointAndProcessDeadStatus(
      socketPath,
      pidPath,
      observedPid,
      reusableClient ? idleRetireWaitMs : IDLE_ERROR_EXIT_WAIT_MS,
      { expectedOwner: shutdownTarget, onLiveOwner }
    )
    return probes.toUnackedExitResult(waitStatus, 'retired')
  }
  if (
    didRequestShutdown &&
    (protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION || options?.waitForProcessExit)
  ) {
    if (idleOnly) {
      const waitStatus = await exitWait.waitForDaemonEndpointAndProcessDeadStatus(
        socketPath,
        pidPath,
        observedPid,
        idleRetireWaitMs,
        // Out-of-process daemons must confirm PID exit so disposeResources()/Rust host teardown cannot race replacement.
        {
          acceptUnlinkedAfterRetire: observedPid === process.pid,
          listenerDrainMs: IDLE_RETIRE_LISTENER_DRAIN_MS,
          expectedOwner: shutdownTarget,
          onLiveOwner
        }
      )
      return waitStatus === 'exited'
        ? { cleaned: true, killedCount, killedRelayCount, idleOutcome: 'retired' }
        : {
            cleaned: false,
            killedCount: 0,
            idleOutcome: waitStatus === 'replaced' ? 'replaced' : 'retiring-timeout'
          }
    }
    await probes.settleNonIdleShutdownExit({
      socketPath,
      pidPath,
      observedPid,
      target: shutdownTarget,
      shutdownAccepted,
      unackedShutdownVerified,
      killedRelayCount,
      options
    })
    return { cleaned: true, killedCount, killedRelayCount }
  }

  // killStaleDaemon already performs identity-checked PID cleanup; only remove proven pre-v24 records after death.
  if (
    didRequestShutdown &&
    protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION &&
    preProbeLegacyPid &&
    preProbeLegacyPid.owner.pid === observedPid &&
    endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))
  ) {
    await claimAndUnlinkDaemonPidFile(
      pidPath,
      (contents) => contents === preProbeLegacyPid.contents && !options?.isCanceled?.()
    )
  }

  if (shutdownAccepted) {
    probes.safeCallback(options?.onShutdownAccepted)
  }
  if (didRequestShutdown) {
    probes.safeCallback(() => options?.onTargetStopped?.({ killedRelayCount }))
  }
  return { cleaned: didRequestShutdown, killedCount, killedRelayCount }
}
