import { unlinkSync } from 'node:fs'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { probeDaemonSocket as probeSocket } from './daemon-launch-paths'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { countLiveDaemonSessions, type ListSessionsResult } from '../protocol/daemon-rpc-contract'
import { countEndedDaemonRelays, countRunningDaemonWork } from '../protocol/daemon-running-work'

export const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000

/** `shutdown` was sent, but the endpoint was still up when the wait ran out; the daemon may be exiting. */
export class DaemonShutdownExitTimeoutError extends Error {
  readonly endedRelayCount: number | undefined

  constructor(endedRelayCount: number | undefined) {
    super('Timed out waiting for daemon self-shutdown')
    this.name = 'DaemonShutdownExitTimeoutError'
    this.endedRelayCount = endedRelayCount
  }
}

export type OrphanedDaemonCleanupResult = {
  /** Reports shutdown or confirmed stale-process termination. */
  cleaned: boolean
  /** Number of live PTY sessions killed during cleanup (surfaced to the user). */
  killedCount: number
  /** Live chat relays the stop ended (v63+ daemons); kept apart so PTY counts read as before. */
  killedRelayCount?: number
  /** `unlessRunning` only: ended relays the stop discarded along with their uncollected output. */
  endedRelayCount?: number
}

export async function cleanupDaemonForProtocol(
  runtimeDir: string,
  protocolVersion: number,
  /** When set, stop only if the authenticated endpoint owner is this pid; never fall back to a pid kill. */
  expectedOwnerPid?: number,
  options?: {
    /** Atomically retire via `shutdownIfIdle`; never kill live sessions or fall back to PID kill. */ idleOnly?: boolean
    /** Stop only when no PTY or agent still runs; ended relays' uncollected output goes with it. */
    unlessRunning?: boolean
  }
): Promise<OrphanedDaemonCleanupResult> {
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const idleOnly = options?.idleOnly === true

  const alive = await probeSocket(socketPath)
  if (!alive) {
    if (idleOnly || protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      // An unreachable endpoint does not identify the PID record's owner; leave cleanup to the daemon.
      return { cleaned: false, killedCount: 0 }
    }
    try {
      unlinkSync(pidPath)
    } catch {
      // Old-protocol PID cleanup is best-effort.
    }
    return { cleaned: false, killedCount: 0 }
  }

  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  let killedCount = 0
  let killedRelayCount = 0
  let endedRelayCount: number | undefined
  let didRequestShutdown = false
  let didKillStaleDaemon = false
  try {
    await client.ensureConnected()
    if (expectedOwnerPid !== undefined && client.getDaemonIdentity()?.pid !== expectedOwnerPid) {
      throw new DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
      )
    }
    if (idleOnly) {
      const result = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
      if (result?.retiring !== true) {
        return { cleaned: false, killedCount: 0 }
      }
      didRequestShutdown = true
    } else {
      const listed = await client
        .request<ListSessionsResult>('listSessions', undefined)
        .catch(() => null)
      // Checked here, not by the daemon: a stale daemon runs old code that has no such check. The
      // listing is the last request before `shutdown`, but work started in between (for example a
      // second Orca instance opening a terminal on this daemon) is still ended by the stop.
      if (options?.unlessRunning === true) {
        if (!listed || countRunningDaemonWork(listed) !== 0) {
          return { cleaned: false, killedCount: 0 }
        }
        endedRelayCount = countEndedDaemonRelays(listed)
      }
      const sessions: ListSessionsResult = listed ?? { sessions: [] }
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
      return { cleaned: false, killedCount: 0 }
    }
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
  } finally {
    client.disconnect()
  }

  if (didRequestShutdown && protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
    if (!(await waitForDaemonEndpointExit(socketPath))) {
      if (idleOnly) {
        return { cleaned: false, killedCount: 0 }
      }
      // Require endpoint shutdown before replacement; the old daemon may still be disposing terminals.
      throw new DaemonShutdownExitTimeoutError(endedRelayCount)
    }
    return { cleaned: true, killedCount, killedRelayCount, ...withEnded(endedRelayCount) }
  }

  try {
    unlinkSync(pidPath)
  } catch {
    // PID cleanup must not turn successful shutdown into failure.
  }

  return {
    cleaned: didRequestShutdown || didKillStaleDaemon,
    killedCount,
    killedRelayCount,
    ...withEnded(endedRelayCount)
  }
}

function withEnded(endedRelayCount: number | undefined): { endedRelayCount?: number } {
  return endedRelayCount === undefined ? {} : { endedRelayCount }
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
