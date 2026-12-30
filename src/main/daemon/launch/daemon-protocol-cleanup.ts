import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { DaemonClient } from '../transport/client/daemon-client'
import {
  DaemonConnectTimeoutError,
  DaemonHelloTimeoutError
} from '../protocol/daemon-connection-error'
import * as adoption from './daemon-endpoint-adoption'
import * as exitWait from './daemon-endpoint-exit-wait'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import type { OrphanedDaemonCleanupResult } from './daemon-spawner-types'
import {
  checkUnansweredIdleRetirement,
  confirmIdleRetirement,
  IDLE_ERROR_EXIT_WAIT_MS,
  requestIdleRetirement
} from './daemon-idle-retirement'
import { stopRecordedDaemon } from './daemon-recorded-owner-stop'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import * as probes from './daemon-cleanup-probes'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { countLiveDaemonSessions, type ListSessionsResult } from '../protocol/daemon-rpc-contract'
import * as endedRelays from './daemon-ended-relays-retirement'

export {
  DAEMON_SELF_SHUTDOWN_WAIT_MS,
  DaemonShutdownExitTimeoutError
} from './daemon-cleanup-probes'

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
  const mayReuse = idleOnly || options?.unlessRunning === true
  const reusableClient = mayReuse && matchingClient?.isConnected() ? matchingClient : null
  if (prior && prior !== reusableClient) {
    prior.disconnect()
  }
  let observedPid =
    options?.observedPid ?? expectedOwnerPid ?? matchingClient?.getDaemonIdentity()?.pid
  // Pin PID fallback and pre-v24 record cleanup before the first endpoint probe.
  const beforeProbe = !idleOnly ? await probes.readPidRecord(pidPath) : null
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

  let controlAnswered = false
  // A stream timeout must never authorize PID fallback after control identified a replacement.
  const assertControlIdentity = (owner: DaemonEndpointIdentity | null): void => {
    controlAnswered = true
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
  let endedRelayCount: number | undefined
  let didRequestShutdown = false
  let shutdownAccepted = false
  let unackedShutdownVerified = false
  let shutdownTarget = typeof expectedOwner === 'object' ? expectedOwner : null
  let idleTransportFailed = false
  let keepReusableClient = false
  let isRetiring = idleOnly
  const isTargetKnownExited = (): boolean =>
    !options?.isCanceled?.() &&
    (options?.targetConfirmedExited === true ||
      exitWait.isTargetDaemonProcessExited(observedPid, shutdownTarget))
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
      if (!(await requestIdleRetirement(client, options?.isCanceled))) {
        keepReusableClient = endedRelays.keepsClientOnBusy(options, reusableClient)
        return { cleaned: false, killedCount: 0, idleOutcome: 'busy' }
      }
      didRequestShutdown = true
      options?.onShutdownAccepted?.()
    } else {
      const listed = await client
        .request<ListSessionsResult>('listSessions', undefined)
        .catch(() => null)
      const retirement = await endedRelays.retireDaemonRunningNothing(client, listed, options)
      if (retirement?.outcome === 'keep') {
        keepReusableClient = endedRelays.keepsClientOnBusy(options, reusableClient)
        return { cleaned: false, killedCount: 0 }
      }
      endedRelayCount = retirement?.endedRelayCount
      isRetiring = retirement?.outcome === 'retiring'
      ;({ killedCount, killedRelayCount } = countKilledWork(listed ?? { sessions: [] }))
      endedRelays.assertShutdownMayProceed(client, retirement, options)
      options?.onShutdownRequested?.()
      didRequestShutdown = true
      try {
        await endedRelays.requestShutdownUnlessRetiring(client, retirement)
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
        (error instanceof DaemonHelloTimeoutError ||
          (error instanceof DaemonConnectTimeoutError && !controlAnswered)) &&
        typeof expectedOwner === 'object' &&
        options?.ownedLaunchNonce === expectedOwner.launchNonce &&
        beforeProbe &&
        sameEndpointIdentity(expectedOwner, beforeProbe.owner)
      if (expectedOwnerPid !== undefined && !ownedTimeout) {
        if (isTargetKnownExited()) {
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
      const cleaned = await stopRecordedDaemon(
        {
          runtimeDir,
          socketPath,
          tokenPath,
          protocolVersion,
          recordedOwner: beforeProbe?.owner ?? null,
          requiredLaunchNonce: ownedTimeout ? options?.ownedLaunchNonce : undefined
        },
        isTargetKnownExited,
        killedRelayCount,
        options
      )
      return { cleaned, killedCount, killedRelayCount }
    }
  } finally {
    if (!keepReusableClient) {
      client.disconnect()
    }
  }

  const target = { socketPath, pidPath, pid: observedPid, identity: shutdownTarget }
  if (idleTransportFailed) {
    return checkUnansweredIdleRetirement(target, reusableClient !== null, options)
  }
  if (
    didRequestShutdown &&
    (protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION || options?.waitForProcessExit)
  ) {
    if (isRetiring) {
      return {
        ...(await confirmIdleRetirement(target, options)),
        ...withEnded(endedRelayCount)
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
      endedRelayCount,
      options
    })
    return { cleaned: true, killedCount, killedRelayCount, ...withEnded(endedRelayCount) }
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
  return {
    cleaned: didRequestShutdown,
    killedCount,
    killedRelayCount,
    ...withEnded(endedRelayCount)
  }
}

function withEnded(endedRelayCount: number | undefined): { endedRelayCount?: number } {
  return endedRelayCount === undefined ? {} : { endedRelayCount }
}

function countKilledWork(sessions: ListSessionsResult): {
  killedCount: number
  killedRelayCount: number
} {
  const killedCount = sessions.sessions.filter((s) => s.isAlive).length
  // Ended relays kept for collection have no agent left to kill.
  const killedRelayCount =
    typeof sessions.runningRelays === 'number'
      ? sessions.runningRelays
      : countLiveDaemonSessions(sessions) - killedCount
  return { killedCount, killedRelayCount }
}
