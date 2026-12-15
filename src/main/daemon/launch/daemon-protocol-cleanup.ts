import { unlink } from 'node:fs/promises'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { probeDaemonSocket as probeSocket } from './daemon-launch-paths'
import { waitForDaemonEndpointAndProcessDeadStatus } from './daemon-endpoint-exit-wait'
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
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from './daemon-shutdown-deadline'

const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000
// Exceed the daemon's own shutdown deadline so an idle retiring daemon that hits its deadline finishes exiting first.
const DAEMON_IDLE_RETIRE_WAIT_MS = DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000
// Covers DaemonServerLifecycle.SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS (1_000ms) plus listener close slack.
const IDLE_RETIRE_LISTENER_DRAIN_MS = 1_500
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
  /** When set, stop only if the authenticated endpoint owner is this pid; never fall back to a pid kill. */
  expectedOwnerPid?: number,
  options?: {
    /** Atomically retire via `shutdownIfIdle`; never kill live sessions or fall back to PID kill. */ idleOnly?: boolean
    /** Reuse an already-connected adoption client so disconnecting it does not race idle self-retirement. */ existingClient?: DaemonClient
    /** Leave a reused adoption client connected when shutdownIfIdle declines (busy) so handover/preservation has no zero-client gap. */ keepClientOnBusy?: boolean
    /** Known incumbent PID used to verify process exit before treating an unconfirmed dead socket as retired. */ observedPid?: number
    /** Override idle-retire process exit wait (testing). */ idleRetireWaitMs?: number
  }
): Promise<OrphanedDaemonCleanupResult> {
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

  if (!reusableClient) {
    if (idleOnly) {
      const probe = await probeSocketConnect(socketPath)
      if (endpointIsProvenDead(probe)) {
        const waitStatus = await waitForDaemonEndpointAndProcessDeadStatus(
          socketPath,
          pidPath,
          observedPid,
          IDLE_ERROR_EXIT_WAIT_MS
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
  let keepReusableClient = false
  try {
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
      const killOutcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath, protocolVersion)
      didKillStaleDaemon = killOutcome.killed
      if (killOutcome.liveOwnerSurvived) {
        // A surviving owner prevents a replacement from publishing; do not report successful cleanup.
        throw new DaemonEndpointOwnershipError(
          'Daemon cleanup aborted: the existing daemon could not be confirmed stopped'
        )
      }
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

  if (didRequestShutdown && protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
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
