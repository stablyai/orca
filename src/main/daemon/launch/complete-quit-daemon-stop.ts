import { setTimeout as delay } from 'node:timers/promises'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { drainHostLaunches } from '../../startup/quit/host-shutdown-state'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
import { bootOutMacDaemonJobs } from '../executable-host/macos/macos-retired-daemon-jobs'
import { pendingLazyRelayLaunch } from '../provider-relay/lazy-relay-daemon-host'
import { DaemonClient } from '../transport/client/daemon-client'
import { DAEMON_SELF_SHUTDOWN_WAIT_MS, readPidRecord } from './daemon-cleanup-probes'
import { waitForDaemonEndpointAndProcessDead } from './daemon-endpoint-exit-wait'
import { readDaemonPidFileProtocols } from './daemon-generation-liveness'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { liveDaemonProtocols, profileRuntimeDirs } from './local-terminal-daemon-stop'

const COMPLETE_QUIT_RPC_TIMEOUT_MS = 1_500
const PROCESS_EXIT_POLL_MS = 50

type ObservedPids = Set<number>

async function capturePidRecords(userDataPath: string, observed: ObservedPids): Promise<void> {
  await Promise.all(
    profileRuntimeDirs(userDataPath).map(async (dir) => {
      const protocols = await readDaemonPidFileProtocols(dir)
      await Promise.all(
        protocols.map(async (protocol) => {
          const record = await readPidRecord(getDaemonPidPath(dir, protocol))
          if (record) {
            observed.add(record.owner.pid)
          }
        })
      )
    })
  )
}

export async function captureDesktopProfileDaemonPids(): Promise<ObservedPids> {
  const observed = new Set<number>()
  await capturePidRecords(getCanonicalUserDataPath(), observed)
  return observed
}

async function stopDaemonGeneration(
  runtimeDir: string,
  protocolVersion: number,
  deadlineAt: number,
  observed: ObservedPids
): Promise<void> {
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const remaining = () => Math.max(0, deadlineAt - Date.now())
  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  let observedPid = (await readPidRecord(pidPath))?.owner.pid
  if (observedPid !== undefined) {
    observed.add(observedPid)
  }
  try {
    if (remaining() === 0) {
      throw new Error('Complete quit expired before requesting daemon shutdown')
    }
    let retiring = false
    try {
      await client.ensureConnectedWithin(Math.min(remaining(), COMPLETE_QUIT_RPC_TIMEOUT_MS))
      const authenticatedPid = client.getDaemonIdentity()?.pid
      if (authenticatedPid !== undefined) {
        observedPid = authenticatedPid
        observed.add(authenticatedPid)
      }
      const timeout = Math.min(remaining(), COMPLETE_QUIT_RPC_TIMEOUT_MS)
      if (observedPid !== undefined && timeout > 0) {
        // Older daemons may only retire when already idle. Never force a shutdown
        // from here: a relay may have output that a client still needs to replay.
        const result = await client.request<{ retiring: boolean }>(
          'shutdownIfIdle',
          { stopProviderRelays: true },
          timeout
        )
        retiring = result.retiring === true
      }
    } catch {
      // The endpoint may be in the process of closing. Check both it and its PID.
    }
    const exited = await waitForDaemonEndpointAndProcessDead(
      socketPath,
      pidPath,
      observedPid,
      retiring ? Math.min(remaining(), DAEMON_SELF_SHUTDOWN_WAIT_MS) : 0,
      {
        acceptUnlinkedAfterRetire: observedPid === process.pid && retiring,
        listenerDrainMs: DAEMON_SELF_SHUTDOWN_WAIT_MS
      }
    )
    if (!exited) {
      throw new Error('Could not confirm the daemon exited after requesting shutdown')
    }
    if (observedPid !== undefined) {
      observed.delete(observedPid)
    }
  } finally {
    client.disconnect()
  }
}

async function sweep(
  userDataPath: string,
  deadlineAt: number,
  signal: AbortSignal,
  observed: ObservedPids
): Promise<PromiseSettledResult<void>[]> {
  await capturePidRecords(userDataPath, observed)
  const live = await liveDaemonProtocols(userDataPath, signal)
  return Promise.allSettled(
    live.map(({ dir, protocol }) => stopDaemonGeneration(dir, protocol, deadlineAt, observed))
  )
}

async function confirmProfileStopped(
  userDataPath: string,
  deadlineAt: number,
  signal: AbortSignal,
  observed: ObservedPids,
  results: PromiseSettledResult<void>[]
): Promise<void> {
  const failure = results.find((result) => result.status === 'rejected')
  if (signal.aborted && failure) {
    throw failure.reason
  }
  signal.throwIfAborted()
  if ((await liveDaemonProtocols(userDataPath, signal)).length > 0) {
    throw failure ? failure.reason : new Error('The terminal background process is still running.')
  }
  // A generation can unlink its PID and endpoint before the process actually exits.
  const processDeadline = Math.min(deadlineAt, Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS)
  while ([...observed].some((pid) => inspectProcessLiveness(pid).status !== 'exited')) {
    if (Date.now() >= processDeadline) {
      throw failure
        ? failure.reason
        : new Error('Could not confirm the daemon exited after requesting shutdown')
    }
    await delay(Math.min(PROCESS_EXIT_POLL_MS, processDeadline - Date.now()))
  }
  if (process.platform === 'darwin') {
    await bootOutMacDaemonJobs(userDataPath)
  }
  if ((await liveDaemonProtocols(userDataPath, signal)).length > 0) {
    throw new Error('The terminal background process is still running.')
  }
}

export async function stopLocalTerminalDaemonsForCompleteQuit(
  userDataPath: string,
  deadlineAt: number,
  observed: ObservedPids = new Set()
): Promise<void> {
  const signal = AbortSignal.timeout(Math.max(0, deadlineAt - Date.now()))
  const results = await sweep(userDataPath, deadlineAt, signal, observed)
  await confirmProfileStopped(userDataPath, deadlineAt, signal, observed, results)
}

export function stopDesktopProfileTerminalDaemons(
  deadlineAt: number,
  observed: ObservedPids
): Promise<void> {
  return stopLocalTerminalDaemonsForCompleteQuit(getCanonicalUserDataPath(), deadlineAt, observed)
}

export async function disconnectAndStopLocalTerminalDaemons(
  userDataPath: string,
  deadlineAt: number,
  observed: ObservedPids = new Set()
): Promise<void> {
  const pendingRelayLaunch = pendingLazyRelayLaunch()
  const [{ disconnectDaemon }, { knownTerminalDaemonPids }] = await Promise.all([
    import('../providers/lifecycle/daemon-provider-state'),
    import('./complete-quit-daemon-identities')
  ])
  for (const pid of knownTerminalDaemonPids()) {
    observed.add(pid)
  }
  await capturePidRecords(userDataPath, observed)
  await disconnectDaemon('dispose')
  const signal = AbortSignal.timeout(Math.max(0, deadlineAt - Date.now()))
  await Promise.allSettled([
    sweep(userDataPath, deadlineAt, signal, observed),
    pendingRelayLaunch,
    drainHostLaunches()
  ])
  // Launches can publish after the first sweep starts, so the final proof owns the outcome.
  await stopLocalTerminalDaemonsForCompleteQuit(userDataPath, deadlineAt, observed)
}
