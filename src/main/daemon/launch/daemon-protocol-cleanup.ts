import { readFile } from 'node:fs/promises'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { waitForDaemonEndpointAndProcessDead } from './daemon-live-handover-gate'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import {
  DAEMON_UNAVAILABLE_RECONNECT_MESSAGE,
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../protocol/daemon-errors'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { countLiveDaemonSessions, type ListSessionsResult } from '../protocol/daemon-rpc-contract'

const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000
const IDLE_SHUTDOWN_RETRY_DELAY_MS = 50
const IDLE_ERROR_EXIT_WAIT_MS = 2_500

function isIdleCleanupDisconnectError(error: unknown): boolean {
  if (error instanceof DaemonEndpointOwnershipError || error instanceof DaemonRequestTimeoutError) {
    return false
  }
  if (error instanceof DaemonConnectionLostError) {
    return true
  }
  if (error instanceof DaemonProtocolError) {
    return (
      error.message === DAEMON_UNAVAILABLE_RECONNECT_MESSAGE ||
      error.message === 'Connection closed before hello response' ||
      error.message === 'Control socket closed during connection'
    )
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : ''
  return (
    code === 'ENOENT' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'EOF'
  )
}

export type OrphanedDaemonCleanupResult = {
  /** Reports shutdown or confirmed stale-process termination. */
  cleaned: boolean
  /** Number of live PTY sessions killed during cleanup (surfaced to the user). */
  killedCount: number
  /** Live chat relays the stop ended (v63+ daemons); kept apart so PTY counts read as before. */
  killedRelayCount?: number
}

export async function cleanupDaemonForProtocol(
  runtimeDir: string,
  protocolVersion: number,
  /** Targeted stops require an authenticated match and never fall back to a PID kill. */
  expectedOwner?: number | DaemonEndpointIdentity,
  options?: {
    isCanceled?: () => boolean
    onShutdownConfirmed?: () => void
    /** Atomically retire via `shutdownIfIdle`; never kill live sessions or fall back to PID kill. */ idleOnly?: boolean
    /** Reuse an already-connected adoption client so disconnecting it does not race idle self-retirement. */ existingClient?: DaemonClient
    /** Known incumbent PID used to verify process exit before treating an unconfirmed dead socket as retired. */ observedPid?: number
  }
): Promise<OrphanedDaemonCleanupResult> {
  const expectedOwnerPid = typeof expectedOwner === 'number' ? expectedOwner : expectedOwner?.pid
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const idleOnly = options?.idleOnly === true
  const matchingClient =
    options?.existingClient &&
    options.existingClient.socketPath === socketPath &&
    options.existingClient.protocolVersion === protocolVersion
      ? options.existingClient
      : null
  const reusableClient = idleOnly && matchingClient?.isConnected() ? matchingClient : null
  if (options?.existingClient && options.existingClient !== reusableClient) {
    options.existingClient.disconnect()
  }
  let observedPid =
    options?.observedPid ?? expectedOwnerPid ?? matchingClient?.getDaemonIdentity()?.pid
  // Capture pre-v24 PID ownership BEFORE probing the endpoint so a post-probe replacement is never removed.
  const preProbeLegacyPid =
    !idleOnly &&
    typeof expectedOwner !== 'object' &&
    protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION
      ? await readLegacyPidRecord(pidPath)
      : null

  if (!reusableClient) {
    if (idleOnly) {
      const probe = await probeSocketConnect(socketPath)
      if (endpointIsProvenDead(probe)) {
        const processExited = await waitForDaemonEndpointAndProcessDead(
          socketPath,
          pidPath,
          observedPid,
          IDLE_ERROR_EXIT_WAIT_MS
        )
        return { cleaned: processExited, killedCount: 0 }
      }
      if (probe !== 'connected') {
        return { cleaned: false, killedCount: 0 }
      }
    } else {
      const probe = await probeSocketConnect(socketPath)
      if (probe !== 'connected') {
        if (!endpointIsProvenDead(probe)) {
          throw new DaemonEndpointOwnershipError(
            'Daemon cleanup aborted: could not verify the terminal daemon endpoint'
          )
        }
        if (
          preProbeLegacyPid &&
          (expectedOwnerPid === undefined || preProbeLegacyPid.pid === expectedOwnerPid)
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

  const client = reusableClient ?? new DaemonClient({ socketPath, tokenPath, protocolVersion })
  let killedCount = 0
  let killedRelayCount = 0
  let didRequestShutdown = false
  let didKillStaleDaemon = false
  let idleTransportFailed = false
  try {
    if (!reusableClient) {
      await client.ensureConnected()
    }
    const owner = client.getDaemonIdentity()
    observedPid ??= owner?.pid
    if (
      (expectedOwnerPid !== undefined && owner?.pid !== expectedOwnerPid) ||
      (typeof expectedOwner === 'object' && (!owner || !sameEndpointIdentity(expectedOwner, owner)))
    ) {
      throw new DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
      )
    }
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
        return { cleaned: false, killedCount: 0 }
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
      options?.onShutdownConfirmed?.()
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
      if (expectedOwnerPid !== undefined) {
        // A targeted stop never kills by pid: the owner it would find may be a replacement.
        throw error instanceof DaemonEndpointOwnershipError
          ? error
          : new DaemonEndpointOwnershipError(
              'Daemon cleanup aborted: the expected daemon could not be verified'
            )
      }
      // Wedged or older daemons may need PID cleanup when RPC fails; leave the endpoint to its publisher.
      const killOutcome = await killStaleDaemon(
        runtimeDir,
        socketPath,
        tokenPath,
        protocolVersion,
        { isCanceled: options?.isCanceled }
      )
      didKillStaleDaemon = killOutcome.killed
      if (killOutcome.liveOwnerSurvived) {
        // A surviving owner prevents a replacement from publishing; do not report successful cleanup.
        throw new DaemonEndpointOwnershipError(
          'Daemon cleanup aborted: the existing daemon could not be confirmed stopped'
        )
      }
    }
  } finally {
    client.disconnect()
  }

  if (idleTransportFailed) {
    const provenExited = await waitForDaemonEndpointAndProcessDead(
      socketPath,
      pidPath,
      observedPid,
      IDLE_ERROR_EXIT_WAIT_MS
    )
    return { cleaned: provenExited, killedCount: 0 }
  }

  if (didRequestShutdown && protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
    if (idleOnly) {
      if (
        !(await waitForDaemonEndpointAndProcessDead(
          socketPath,
          pidPath,
          observedPid,
          DAEMON_SELF_SHUTDOWN_WAIT_MS,
          // Out-of-process daemons must confirm PID exit so disposeResources()/Rust host teardown cannot race replacement.
          { acceptUnlinkedAfterRetire: observedPid === process.pid }
        ))
      ) {
        return { cleaned: false, killedCount: 0 }
      }
      return { cleaned: true, killedCount, killedRelayCount }
    }
    if (!(await waitForDaemonEndpointExit(socketPath))) {
      // Require endpoint shutdown before replacement; the old daemon may still be disposing terminals.
      throw new Error('Timed out waiting for daemon self-shutdown')
    }
    return { cleaned: true, killedCount, killedRelayCount }
  }

  // killStaleDaemon already performs identity-checked PID cleanup; only remove proven pre-v24 records after death.
  if (
    didRequestShutdown &&
    !didKillStaleDaemon &&
    protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION &&
    preProbeLegacyPid &&
    preProbeLegacyPid.pid === observedPid &&
    endpointIsProvenDead(await probeSocketConnect(socketPath))
  ) {
    await claimAndUnlinkDaemonPidFile(
      pidPath,
      (contents) => contents === preProbeLegacyPid.contents && !options?.isCanceled?.()
    )
  }

  return { cleaned: didRequestShutdown || didKillStaleDaemon, killedCount, killedRelayCount }
}

async function readLegacyPidRecord(
  pidPath: string
): Promise<{ pid: number; contents: string } | null> {
  try {
    const contents = await readFile(pidPath, 'utf8')
    const parsed = parseDaemonPidFile(contents)
    return parsed && Number.isSafeInteger(parsed.pid) && parsed.pid > 0
      ? { pid: parsed.pid, contents }
      : null
  } catch {
    return null
  }
}

async function waitForDaemonEndpointExit(socketPath: string): Promise<boolean> {
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    if (endpointIsProvenDead(await probeSocketConnect(socketPath))) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return endpointIsProvenDead(await probeSocketConnect(socketPath))
}
