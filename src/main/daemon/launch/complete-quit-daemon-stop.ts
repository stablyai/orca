import { setTimeout as delay } from 'node:timers/promises'
import { awaitWithinDeadline } from '../../../shared/concurrency/promise-timeout-fallback'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { drainHostLaunches } from '../../startup/quit/host-shutdown-state'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
import { bootOutMacDaemonJobs } from '../executable-host/macos/macos-retired-daemon-jobs'
import { pendingLazyRelayLaunch } from '../provider-relay/lazy-relay-daemon-host'
import { DaemonClient } from '../transport/client/daemon-client'
import {
  daemonObservationEnded,
  observeDaemon,
  type DaemonObservations
} from './complete-quit-daemon-observation'
import { DAEMON_SELF_SHUTDOWN_WAIT_MS, readPidRecord } from './daemon-cleanup-probes'
import { waitForDaemonEndpointAndProcessDead } from './daemon-endpoint-exit-wait'
import { readDaemonPidFileProtocols } from './daemon-generation-liveness'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { liveDaemonProtocols, profileRuntimeDirs } from './local-terminal-daemon-stop'

const COMPLETE_QUIT_RPC_TIMEOUT_MS = 1_500
const PROCESS_EXIT_POLL_MS = 50
const FINAL_IDENTITY_CHECK_MS = 500

async function capturePidRecords(
  userDataPath: string,
  observed: DaemonObservations
): Promise<void> {
  await Promise.all(
    profileRuntimeDirs(userDataPath).map(async (dir) => {
      const protocols = await readDaemonPidFileProtocols(dir)
      await Promise.all(
        protocols.map(async (protocol) => {
          const record = await readPidRecord(getDaemonPidPath(dir, protocol))
          if (record) {
            observeDaemon(observed, {
              ...record.owner,
              socketPath: getDaemonSocketPath(dir, protocol),
              tokenPath: getDaemonTokenPath(dir, protocol)
            })
          }
        })
      )
    })
  )
}

export async function captureDesktopProfileDaemons(): Promise<DaemonObservations> {
  const observed: DaemonObservations = new Map()
  await capturePidRecords(getCanonicalUserDataPath(), observed)
  return observed
}

async function waitForControlTransportClose(
  client: DaemonClient,
  deadlineAt: number
): Promise<void> {
  const closed = Promise.withResolvers<void>()
  const unsubscribe = client.onConnectionClosed(() => closed.resolve())
  if (!client.isConnected()) {
    closed.resolve()
  }
  try {
    await awaitWithinDeadline(closed.promise, deadlineAt, Date.now)
  } finally {
    unsubscribe()
  }
}

async function stopDaemonGeneration(
  runtimeDir: string,
  protocolVersion: number,
  deadlineAt: number,
  observed: DaemonObservations
): Promise<void> {
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const remaining = () => Math.max(0, deadlineAt - Date.now())
  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  const record = (await readPidRecord(pidPath))?.owner
  let observedPid = record?.pid
  let observedKey = record
    ? observeDaemon(observed, { ...record, socketPath, tokenPath })
    : undefined
  try {
    if (remaining() === 0) {
      throw new Error('Complete quit expired before requesting daemon shutdown')
    }
    let retiring = false
    let mayRetire = false
    try {
      await client.ensureConnectedWithin(Math.min(remaining(), COMPLETE_QUIT_RPC_TIMEOUT_MS))
      const identity = client.getDaemonIdentity()
      if (identity) {
        observedPid = identity.pid
        observedKey = observeDaemon(observed, { ...identity, socketPath, tokenPath })
      }
      const timeout = Math.min(remaining(), COMPLETE_QUIT_RPC_TIMEOUT_MS)
      if (observedPid !== undefined && timeout > 0) {
        // Older daemons may only retire when already idle. Never force a shutdown
        // from here: a relay may have output that a client still needs to replay.
        mayRetire = true
        const result = await client.request<{ retiring: boolean }>(
          'shutdownIfIdle',
          { stopProviderRelays: true },
          timeout
        )
        retiring = result.retiring === true
        mayRetire = retiring
      }
    } catch {
      // The endpoint may be in the process of closing. Check both it and its PID.
    }
    const exitDeadline = Math.min(deadlineAt, Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS)
    if (mayRetire && !retiring) {
      // An unanswered request can still be closing the relays. A probe would add a second transport.
      await waitForControlTransportClose(client, exitDeadline)
    }
    const exited = await waitForDaemonEndpointAndProcessDead(
      socketPath,
      pidPath,
      observedPid,
      mayRetire ? Math.max(0, exitDeadline - Date.now()) : 0,
      {
        acceptUnlinkedAfterRetire: observedPid === process.pid && retiring,
        listenerDrainMs: DAEMON_SELF_SHUTDOWN_WAIT_MS
      }
    )
    if (!exited) {
      throw new Error('Could not confirm the daemon exited after requesting shutdown')
    }
    if (observedKey !== undefined) {
      observed.delete(observedKey)
    }
  } finally {
    client.disconnect()
  }
}

async function sweep(
  userDataPath: string,
  deadlineAt: number,
  signal: AbortSignal,
  observed: DaemonObservations
): Promise<PromiseSettledResult<void>[]> {
  await capturePidRecords(userDataPath, observed)
  const live = await liveDaemonProtocols(userDataPath, signal)
  return Promise.allSettled(
    live.map(({ dir, protocol }) => stopDaemonGeneration(dir, protocol, deadlineAt, observed))
  )
}

async function dropEndedDaemons(observed: DaemonObservations): Promise<void> {
  await Promise.all(
    [...observed].map(async ([key, observation]) => {
      if (await daemonObservationEnded(observation)) {
        observed.delete(key)
      }
    })
  )
}

async function confirmProfileStopped(
  userDataPath: string,
  deadlineAt: number,
  signal: AbortSignal,
  observed: DaemonObservations,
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
  const processDeadline = Math.min(
    deadlineAt - FINAL_IDENTITY_CHECK_MS,
    Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  )
  await dropEndedDaemons(observed)
  // The identity check reads process files, so only liveness is polled.
  while (observed.size > 0 && Date.now() < processDeadline) {
    await delay(Math.min(PROCESS_EXIT_POLL_MS, processDeadline - Date.now()))
    for (const [key, { pid }] of observed) {
      if (inspectProcessLiveness(pid).status === 'exited') {
        observed.delete(key)
      }
    }
  }
  // Another process may have taken an exited daemon's PID during the wait.
  await dropEndedDaemons(observed)
  if (observed.size > 0) {
    throw failure
      ? failure.reason
      : new Error('Could not confirm the daemon exited after requesting shutdown')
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
  observed: DaemonObservations = new Map()
): Promise<void> {
  const signal = AbortSignal.timeout(Math.max(0, deadlineAt - Date.now()))
  const results = await sweep(userDataPath, deadlineAt, signal, observed)
  await confirmProfileStopped(userDataPath, deadlineAt, signal, observed, results)
}

export function stopDesktopProfileTerminalDaemons(
  deadlineAt: number,
  observed: DaemonObservations
): Promise<void> {
  return stopLocalTerminalDaemonsForCompleteQuit(getCanonicalUserDataPath(), deadlineAt, observed)
}

export async function disconnectAndStopLocalTerminalDaemons(
  userDataPath: string,
  deadlineAt: number,
  observed: DaemonObservations = new Map()
): Promise<void> {
  const pendingRelayLaunch = pendingLazyRelayLaunch()
  const [{ disconnectDaemon }, { captureKnownTerminalDaemons }] = await Promise.all([
    import('../providers/lifecycle/daemon-provider-state'),
    import('./complete-quit-daemon-identities')
  ])
  captureKnownTerminalDaemons(observed)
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
