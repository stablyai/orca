import { unlink } from 'node:fs/promises'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { probeDaemonSocket as probeSocket } from './daemon-launch-paths'
import { waitForDaemonEndpointAndProcessDead } from './daemon-live-handover-gate'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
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
const QUIT_DAEMON_CONNECT_TIMEOUT_MS = 1_000
const QUIT_DAEMON_EXIT_GRACE_MS = 1_500
const QUIT_DAEMON_FALLBACK_RESERVE_MS = 500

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
  /** When set, stop only if the authenticated endpoint owner is this pid; never fall back to a pid kill. */
  expectedOwnerPid?: number,
  options?: {
    /** Atomically retire via `shutdownIfIdle`; never kill live sessions or fall back to PID kill. */ idleOnly?: boolean
    /** Reuse an already-connected adoption client so disconnecting it does not race idle self-retirement. */ existingClient?: DaemonClient
    /** Known incumbent PID used to verify process exit before treating an unconfirmed dead socket as retired. */ observedPid?: number
    /** Complete quit skips the session census and shares the desktop's shutdown deadline. */ deadlineAt?: number
  }
): Promise<OrphanedDaemonCleanupResult> {
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const idleOnly = options?.idleOnly === true
  const deadlineAt = options?.deadlineAt
  if (deadlineAt !== undefined && (idleOnly || expectedOwnerPid !== undefined)) {
    throw new Error('Complete quit requires profile-wide daemon cleanup')
  }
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

  if (!reusableClient && deadlineAt === undefined) {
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
      const alive = await probeSocket(socketPath)
      if (!alive) {
        if (protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
          // An unreachable endpoint does not identify the PID record's owner; leave cleanup to the daemon.
          return { cleaned: false, killedCount: 0 }
        }
        try {
          await unlink(pidPath)
        } catch {
          // Old-protocol PID cleanup is best-effort.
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
    if (deadlineAt !== undefined) {
      if (await requestCompleteQuitShutdown(client, pidPath, deadlineAt)) {
        return { cleaned: true, killedCount: 0 }
      }
      throw new Error('Could not confirm the daemon exited after requesting shutdown')
    }
    if (!reusableClient) {
      await client.ensureConnected()
    }
    observedPid ??= client.getDaemonIdentity()?.pid
    if (expectedOwnerPid !== undefined && client.getDaemonIdentity()?.pid !== expectedOwnerPid) {
      throw new DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
      )
    }
    if (idleOnly) {
      let result = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
      if (result?.retiring !== true) {
        // A preceding short-lived probe client's disconnect may still be draining on the daemon.
        await new Promise((resolve) => setTimeout(resolve, IDLE_SHUTDOWN_RETRY_DELAY_MS))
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

      // One shutdown RPC avoids racing per-session kills against daemon exit.
      await client.request('shutdown', { killSessions: true }).catch(() => {
        // Shutdown may close the socket before replying.
      })
      didRequestShutdown = true
    }
  } catch (error) {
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
        undefined,
        deadlineAt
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

  if (deadlineAt !== undefined) {
    return { cleaned: didKillStaleDaemon, killedCount: 0 }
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

  try {
    await unlink(pidPath)
  } catch {
    // PID cleanup must not turn successful shutdown into failure.
  }

  return { cleaned: didRequestShutdown || didKillStaleDaemon, killedCount, killedRelayCount }
}

async function requestCompleteQuitShutdown(
  client: DaemonClient,
  pidPath: string,
  deadlineAt: number
): Promise<boolean> {
  const connectTimeout = Math.min(QUIT_DAEMON_CONNECT_TIMEOUT_MS, deadlineAt - Date.now())
  let requestedShutdown = false
  let shutdownAcknowledged = false
  let observedPid: number | undefined
  if (connectTimeout > 0) {
    try {
      await client.ensureConnectedWithin(connectTimeout)
      observedPid = client.getDaemonIdentity()?.pid
      const requestTimeout = deadlineAt - Date.now() - QUIT_DAEMON_FALLBACK_RESERVE_MS
      if (requestTimeout > 0) {
        // Quit can send shutdown even when a daemon cannot list its sessions.
        requestedShutdown = true
        await client.request('shutdown', { killSessions: true }, requestTimeout)
        shutdownAcknowledged = true
      }
    } catch {
      // The daemon may close the socket before replying. Verify before falling back.
    } finally {
      client.disconnect()
    }
  }
  return (
    requestedShutdown &&
    (await waitForDaemonEndpointAndProcessDead(
      client.socketPath,
      pidPath,
      observedPid,
      Math.min(deadlineAt - Date.now(), QUIT_DAEMON_EXIT_GRACE_MS),
      { acceptUnlinkedAfterRetire: observedPid === process.pid && shutdownAcknowledged }
    ))
  )
}

async function waitForDaemonEndpointExit(socketPath: string): Promise<boolean> {
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    if (!(await probeSocket(socketPath))) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return !(await probeSocket(socketPath))
}
