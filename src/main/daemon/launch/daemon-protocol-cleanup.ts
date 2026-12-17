import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonHelloTimeoutError } from '../transport/client/daemon-client-hello-handshake'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import {
  waitForDaemonEndpointAndProcessDead,
  waitForDaemonEndpointAndProcessDeadStatus
} from './daemon-endpoint-exit-wait'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { DaemonConnectionLostError } from '../protocol/daemon-errors'
import {
  isIdleCleanupDisconnectError,
  readPidRecord,
  waitForDaemonEndpointExit,
  DAEMON_SELF_SHUTDOWN_WAIT_MS
} from './daemon-cleanup-probes'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { countLiveDaemonSessions, type ListSessionsResult } from '../protocol/daemon-rpc-contract'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from './daemon-shutdown-deadline'

// Exceed the daemon's own shutdown deadline so an idle retiring daemon that hits its deadline finishes exiting first.
const DAEMON_IDLE_RETIRE_WAIT_MS = DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000
// Covers DaemonServerLifecycle.SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS (1_000ms) plus listener close slack.
const IDLE_RETIRE_LISTENER_DRAIN_MS = 1_500
const IDLE_SHUTDOWN_RETRY_DELAY_MS = 50
const IDLE_ERROR_EXIT_WAIT_MS = 2_500

export type IdleDaemonCleanupOutcome = 'retired' | 'busy' | 'replaced' | 'retiring-timeout'

export type OrphanedDaemonCleanupResult = {
  /** Reports shutdown or confirmed stale-process termination. */
  cleaned: boolean
  /** Number of live PTY sessions killed during cleanup (surfaced to the user). */
  killedCount: number
  /** Live chat relays the stop ended (v63+ daemons); kept apart so PTY counts read as before. */
  killedRelayCount?: number
  /** Distinguishes acknowledged retirement timeouts from busy daemons during idle-only cleanup. */
  idleOutcome?: IdleDaemonCleanupOutcome
}

export async function cleanupDaemonForProtocol(
  runtimeDir: string,
  protocolVersion: number,
  /** Targeted stops require an authenticated match. */
  expectedOwner?: number | DaemonEndpointIdentity,
  options?: {
    isCanceled?: () => boolean
    /** Only a manual restart of this app's own authenticated launch can recover a hung hello. */
    ownedLaunchNonce?: string
    waitForProcessExit?: boolean
    onShutdownRequested?: () => void
    /** Atomically retire via `shutdownIfIdle`; never kill live sessions or fall back to PID kill. */ idleOnly?: boolean
    /** Reuse an already-connected adoption client so disconnecting it does not race idle self-retirement. */ existingClient?: DaemonClient
    /** Leave a reused adoption client connected when shutdownIfIdle declines (busy) so handover/preservation has no zero-client gap. */ keepClientOnBusy?: boolean
    /** Known incumbent PID used to verify process exit before treating an unconfirmed dead socket as retired. */ observedPid?: number
    /** Override idle-retire process exit wait (testing). */ idleRetireWaitMs?: number
  }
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
  // Pin PID fallback and pre-v24 record cleanup before the first endpoint probe.
  const beforeProbe =
    !idleOnly && (typeof expectedOwner !== 'object' || options?.ownedLaunchNonce)
      ? await readPidRecord(pidPath)
      : null
  const preProbeLegacyPid = protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION ? beforeProbe : null

  if (!reusableClient) {
    const probe = await probeSocketConnect(socketPath)
    if (idleOnly || (options?.waitForProcessExit && expectedOwnerPid !== undefined)) {
      if (endpointIsProvenDead(probe)) {
        const waitStatus = await waitForDaemonEndpointAndProcessDeadStatus(
          socketPath,
          pidPath,
          observedPid,
          idleOnly ? IDLE_ERROR_EXIT_WAIT_MS : DAEMON_SELF_SHUTDOWN_WAIT_MS
        )
        if (waitStatus === 'exited') {
          return { cleaned: true, killedCount: 0 }
        }
        return {
          cleaned: false,
          killedCount: 0,
          ...(waitStatus === 'replaced' ? { idleOutcome: 'replaced' as const } : {})
        }
      }
      if (probe !== 'connected') {
        return { cleaned: false, killedCount: 0 }
      }
    } else {
      if (probe !== 'connected') {
        if (!endpointIsProvenDead(probe)) {
          throw new DaemonEndpointOwnershipError(
            'Daemon cleanup aborted: could not verify the terminal daemon endpoint'
          )
        }
        if (
          preProbeLegacyPid &&
          (expectedOwnerPid === undefined || preProbeLegacyPid.owner.pid === expectedOwnerPid)
        ) {
          await claimAndUnlinkDaemonPidFile(
            pidPath,
            (contents) => contents === preProbeLegacyPid.contents && !options?.isCanceled?.()
          )
        }
        return { cleaned: false, killedCount: 0 }
      }
    }
  }

  // A stream timeout must never authorize PID fallback after control identified a replacement.
  const assertControlIdentity = (owner: DaemonEndpointIdentity | null): void => {
    if (
      (expectedOwnerPid !== undefined && owner?.pid !== expectedOwnerPid) ||
      (typeof expectedOwner === 'object' && (!owner || !sameEndpointIdentity(expectedOwner, owner)))
    ) {
      throw new DaemonEndpointOwnershipError(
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
  let idleTransportFailed = false
  let keepReusableClient = false
  try {
    if (!reusableClient) {
      await client.ensureConnected()
    }
    const owner = client.getDaemonIdentity()
    observedPid ??= owner?.pid
    assertControlIdentity(owner)
    if (options?.isCanceled?.()) {
      throw new Error('Daemon cleanup canceled')
    }
    if (idleOnly) {
      let result = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
      if (result?.retiring !== true) {
        // A preceding short-lived probe client's disconnect may still be draining on the daemon.
        await new Promise((resolve) => setTimeout(resolve, IDLE_SHUTDOWN_RETRY_DELAY_MS))
        if (options?.isCanceled?.()) {
          throw new Error('Daemon cleanup canceled')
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
        throw new Error('Daemon cleanup canceled')
      }
      if (!client.isConnected()) {
        throw new DaemonConnectionLostError('Daemon disconnected before shutdown')
      }
      options?.onShutdownRequested?.()
      didRequestShutdown = true
      try {
        await client.request('shutdown', { killSessions: true })
      } catch (error) {
        // A disconnect can precede the reply, but a failed write can leave every pane alive.
        if (
          observedPid === undefined ||
          !(await waitForDaemonEndpointAndProcessDead(
            socketPath,
            pidPath,
            observedPid,
            DAEMON_SELF_SHUTDOWN_WAIT_MS
          ))
        ) {
          throw error
        }
      }
    }
  } catch (error) {
    if (didRequestShutdown || options?.isCanceled?.()) {
      throw error
    }
    if (idleOnly) {
      if (!isIdleCleanupDisconnectError(error)) {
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
        // A targeted stop never kills by pid: the owner it would find may be a replacement.
        throw error instanceof DaemonEndpointOwnershipError
          ? error
          : new DaemonEndpointOwnershipError(
              'Daemon cleanup aborted: the expected daemon could not be verified'
            )
      }
      // Wedged or older daemons may need PID cleanup when RPC fails; leave the endpoint to its publisher.
      const outcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath, protocolVersion, {
        isCanceled: options?.isCanceled,
        expectedOwner: beforeProbe?.owner ?? null,
        requiredLaunchNonce: ownedTimeout ? options?.ownedLaunchNonce : undefined
      })
      if (outcome.liveOwnerSurvived || (ownedTimeout && !outcome.killed)) {
        // A surviving owner prevents a replacement from publishing; do not report successful cleanup.
        throw new DaemonEndpointOwnershipError(
          'Daemon cleanup aborted: the existing daemon could not be confirmed stopped'
        )
      }
      return { cleaned: outcome.killed, killedCount, killedRelayCount }
    }
  } finally {
    if (!keepReusableClient) {
      client.disconnect()
    }
  }

  const idleRetireWaitMs = options?.idleRetireWaitMs ?? DAEMON_IDLE_RETIRE_WAIT_MS
  if (idleTransportFailed) {
    // Unacknowledged disconnects must not grant a listener-drain window: a live busy daemon bails out in 2 probes (~50ms).
    const waitStatus = await waitForDaemonEndpointAndProcessDeadStatus(
      socketPath,
      pidPath,
      observedPid,
      reusableClient ? idleRetireWaitMs : IDLE_ERROR_EXIT_WAIT_MS
    )
    if (waitStatus === 'exited') {
      return { cleaned: true, killedCount: 0, idleOutcome: 'retired' }
    }
    return {
      cleaned: false,
      killedCount: 0,
      ...(waitStatus === 'replaced' ? { idleOutcome: 'replaced' as const } : {})
    }
  }

  if (
    didRequestShutdown &&
    (protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION || options?.waitForProcessExit)
  ) {
    if (idleOnly) {
      const waitStatus = await waitForDaemonEndpointAndProcessDeadStatus(
        socketPath,
        pidPath,
        observedPid,
        idleRetireWaitMs,
        // Out-of-process daemons must confirm PID exit so disposeResources()/Rust host teardown cannot race replacement.
        {
          acceptUnlinkedAfterRetire: observedPid === process.pid,
          listenerDrainMs: IDLE_RETIRE_LISTENER_DRAIN_MS
        }
      )
      if (waitStatus === 'exited') {
        return { cleaned: true, killedCount, killedRelayCount, idleOutcome: 'retired' }
      }
      return {
        cleaned: false,
        killedCount: 0,
        idleOutcome: waitStatus === 'replaced' ? 'replaced' : 'retiring-timeout'
      }
    }
    const exited = options?.waitForProcessExit
      ? await waitForDaemonEndpointAndProcessDead(
          socketPath,
          pidPath,
          observedPid,
          DAEMON_SELF_SHUTDOWN_WAIT_MS,
          { acceptUnlinkedAfterRetire: observedPid === process.pid }
        )
      : await waitForDaemonEndpointExit(socketPath)
    if (!exited) {
      // Require endpoint shutdown before replacement; the old daemon may still be disposing terminals.
      throw new Error('Timed out waiting for daemon self-shutdown')
    }
    return { cleaned: true, killedCount, killedRelayCount }
  }

  // killStaleDaemon already performs identity-checked PID cleanup; only remove proven pre-v24 records after death.
  if (
    didRequestShutdown &&
    protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION &&
    preProbeLegacyPid &&
    preProbeLegacyPid.owner.pid === observedPid &&
    endpointIsProvenDead(await probeSocketConnect(socketPath))
  ) {
    await claimAndUnlinkDaemonPidFile(
      pidPath,
      (contents) => contents === preProbeLegacyPid.contents && !options?.isCanceled?.()
    )
  }

  return { cleaned: didRequestShutdown, killedCount, killedRelayCount }
}
