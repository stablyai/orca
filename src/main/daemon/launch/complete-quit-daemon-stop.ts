import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { drainHostLaunches } from '../../startup/quit/host-shutdown-state'
import { bootOutMacDaemonJobs } from '../executable-host/macos/macos-retired-daemon-jobs'
import { pendingLazyRelayLaunch } from '../provider-relay/lazy-relay-daemon-host'
import { DaemonClient } from '../transport/client/daemon-client'
import { DAEMON_SELF_SHUTDOWN_WAIT_MS, readPidRecord } from './daemon-cleanup-probes'
import { waitForDaemonEndpointAndProcessDead } from './daemon-endpoint-exit-wait'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
import { liveDaemonProtocols } from './local-terminal-daemon-stop'

const COMPLETE_QUIT_RPC_TIMEOUT_MS = 1_500

async function stopDaemonGeneration(
  runtimeDir: string,
  protocolVersion: number,
  deadlineAt: number
): Promise<void> {
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const remaining = () => Math.max(0, deadlineAt - Date.now())
  const recordedOwner = (await readPidRecord(pidPath))?.owner
  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  let observedPid = recordedOwner?.pid
  let acknowledged = false
  try {
    if (remaining() === 0) {
      throw new Error('Complete quit expired before requesting daemon shutdown')
    }
    await client.ensureConnectedWithin(Math.min(remaining(), COMPLETE_QUIT_RPC_TIMEOUT_MS))
    observedPid = client.getDaemonIdentity()?.pid ?? observedPid
    if (observedPid === undefined || remaining() === 0) {
      throw new Error('Could not verify the daemon before requesting shutdown')
    }
    acknowledged = await client
      .request(
        'shutdown',
        { killSessions: true },
        Math.min(remaining(), COMPLETE_QUIT_RPC_TIMEOUT_MS)
      )
      .then(
        () => true,
        () => false
      )
  } catch (error) {
    if (remaining() === 0 || client.isConnected()) {
      throw error
    }
    const outcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath, protocolVersion, {
      expectedOwner: recordedOwner ?? null,
      isCanceled: () => remaining() === 0
    })
    if (outcome.liveOwnerSurvived) {
      throw error
    }
  } finally {
    client.disconnect()
  }
  // The daemon can unlink both files before its process finishes draining.
  const exited = await waitForDaemonEndpointAndProcessDead(
    socketPath,
    pidPath,
    observedPid,
    Math.min(remaining(), DAEMON_SELF_SHUTDOWN_WAIT_MS),
    {
      acceptUnlinkedAfterRetire: observedPid === process.pid && acknowledged,
      listenerDrainMs: DAEMON_SELF_SHUTDOWN_WAIT_MS
    }
  )
  if (!exited) {
    throw new Error('Could not confirm the daemon exited after requesting shutdown')
  }
}

export async function stopLocalTerminalDaemonsForCompleteQuit(
  userDataPath: string,
  deadlineAt: number
): Promise<void> {
  const signal = AbortSignal.timeout(Math.max(0, deadlineAt - Date.now()))
  const live = await liveDaemonProtocols(userDataPath, signal)
  const results = await Promise.allSettled(
    live.map(({ dir, protocol }) => stopDaemonGeneration(dir, protocol, deadlineAt))
  )
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
  signal.throwIfAborted()
  if (process.platform === 'darwin') {
    await bootOutMacDaemonJobs(userDataPath)
  }
  if ((await liveDaemonProtocols(userDataPath, signal)).length > 0) {
    throw new Error('The terminal background process is still running.')
  }
}

export function stopDesktopProfileTerminalDaemons(deadlineAt: number): Promise<void> {
  return stopLocalTerminalDaemonsForCompleteQuit(getCanonicalUserDataPath(), deadlineAt)
}

export async function disconnectAndStopLocalTerminalDaemons(
  userDataPath: string,
  deadlineAt: number
): Promise<void> {
  const stop = () => stopLocalTerminalDaemonsForCompleteQuit(userDataPath, deadlineAt)
  const pendingRelayLaunch = pendingLazyRelayLaunch()
  const { disconnectDaemon } = await import('../providers/lifecycle/daemon-provider-state')
  await disconnectDaemon('dispose')
  const firstSweep = await Promise.allSettled([stop(), pendingRelayLaunch, drainHostLaunches()])
  // A launch may have published an endpoint after the first sweep started.
  await stop()
  for (const result of firstSweep) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
}
