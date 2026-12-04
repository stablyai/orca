import type { ChildProcess } from 'node:child_process'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { readFileSync } from 'node:fs'
import {
  getDaemonPidPath,
  unlinkDaemonPidFileWhen,
  unlinkOwnedDaemonPidFile
} from './daemon-spawner'
import {
  endpointIsProvenDead,
  probeSocketConnect,
  type SocketProbeOutcome
} from '../endpoint/publication/daemon-endpoint-probe'
import {
  parseDaemonPidFile,
  type ParsedDaemonPid
} from '../endpoint/identity/daemon-pid-file-parse'
import {
  inspectDaemonProcessIdentity,
  isNoSuchProcessError
} from '../endpoint/identity/daemon-pid-identity'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { setTimeout as delay } from 'node:timers/promises'
import {
  daemonRuntimeOwner,
  onDaemonRuntimeOwnerLoss,
  rethrowIfDaemonRuntimeOwnershipUncertain,
  verifyDaemonRuntimeOwner
} from '../transport/client/daemon-client-socket-connect'

const DAEMON_CHILD_TERMINATION_GRACE_MS = 5_000
const DAEMON_CHILD_FORCE_EXIT_WAIT_MS = 1_000

const KILL_WAIT_MS = 3_000
const KILL_POLL_MS = 100
// SIGKILL waits for uninterruptible syscalls, so signal delivery alone does not confirm exit.
const SIGKILL_CONFIRM_WAIT_MS = 1_000

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    daemonRuntimeOwner.throwIfAborted()
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    if (Date.now() >= deadline) {
      return false
    }
    await delay(KILL_POLL_MS, undefined, { signal: daemonRuntimeOwner })
  }
}

/** Inject probe verdicts because non-socket errno differs across platforms (macOS ENOTSOCK, Linux refused). */
export type StaleDaemonKillTestHooks = {
  probeEndpoint?: (socketPath: string) => Promise<SocketProbeOutcome>
}

export type StaleDaemonKillOutcome = {
  /** Confirmed daemon exit for replacement telemetry. */
  killed: boolean
  /** Daemon absence is unproven; preserve its artifacts and do not fork a competing daemon. */
  liveOwnerSurvived: boolean
}

export async function killStaleDaemon(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  protocolVersion = PROTOCOL_VERSION,
  testHooks?: StaleDaemonKillTestHooks
): Promise<StaleDaemonKillOutcome> {
  daemonRuntimeOwner.throwIfAborted()
  const probeEndpoint = testHooks?.probeEndpoint ?? probeSocketConnect
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  let killedDaemon = false
  let liveOwnerSurvived = false
  // Capture the inspected owner so cleanup cannot remove a later incarnation's record.
  let recordedOwner: ParsedDaemonPid | null = null
  let malformedRecord = false
  try {
    const parsedPid = parseDaemonPidFile(readFileSync(pidPath, 'utf8'))
    recordedOwner = parsedPid
    malformedRecord = parsedPid === null
    await verifyDaemonRuntimeOwner()
    const identity = parsedPid
      ? await inspectDaemonProcessIdentity(
          parsedPid.pid,
          socketPath,
          tokenPath,
          parsedPid.startedAtMs,
          parsedPid.launchSocketPath,
          parsedPid.launchTokenPath
        )
      : 'mismatch'
    daemonRuntimeOwner.throwIfAborted()
    if (
      parsedPid &&
      identity === 'unknown' &&
      !endpointIsProvenDead(await probeEndpoint(socketPath))
    ) {
      // Neither failed inspection nor an inconclusive endpoint probe proves the owner gone.
      console.warn(
        '[daemon] Preserving daemon that could not be inspected: reason=identity_probe_failed'
      )
      return { killed: false, liveOwnerSurvived: true }
    }
    if (parsedPid && identity === 'match') {
      const { pid, startedAtMs } = parsedPid
      try {
        process.kill(pid, 'SIGTERM')
      } catch (error) {
        // Only ESRCH proves absence; other errors must not authorize a competing daemon.
        if (!isNoSuchProcessError(error)) {
          return { killed: false, liveOwnerSurvived: true }
        }
      }
      const deadline = Date.now() + KILL_WAIT_MS
      let exited = false
      while (Date.now() < deadline) {
        try {
          process.kill(pid, 0)
        } catch {
          exited = true
          break
        }
        await delay(KILL_POLL_MS, undefined, { signal: daemonRuntimeOwner })
      }
      if (!exited) {
        // Recheck identity after waiting so PID reuse cannot direct SIGKILL at an unrelated process.
        await verifyDaemonRuntimeOwner()
        const recheck = await inspectDaemonProcessIdentity(
          pid,
          socketPath,
          tokenPath,
          startedAtMs,
          parsedPid.launchSocketPath,
          parsedPid.launchTokenPath
        )
        daemonRuntimeOwner.throwIfAborted()
        if (recheck === 'mismatch') {
          console.warn('[daemon] Skipping SIGKILL for stale daemon: reason=pid_recycled')
          exited = true
        } else if (recheck === 'unknown') {
          // Unknown identity permits reclamation only when the endpoint is proven dead.
          if (endpointIsProvenDead(await probeEndpoint(socketPath))) {
            console.warn('[daemon] Skipping SIGKILL for stale daemon: reason=pid_recycled')
            exited = true
          } else {
            console.warn(
              '[daemon] Preserving daemon that could not be identified: reason=identity_probe_failed'
            )
            liveOwnerSurvived = true
          }
        } else {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            exited = true
          }
          // A process in an uninterruptible syscall may survive SIGKILL until the syscall returns.
          exited = exited || (await waitForProcessExit(pid, SIGKILL_CONFIRM_WAIT_MS))
          if (!exited) {
            console.warn('[daemon] Daemon survived SIGKILL: reason=unconfirmed_exit')
          }
        }
      }
      killedDaemon = exited
      // Unconfirmed exit preserves ownership to prevent a competing replacement.
      liveOwnerSurvived = liveOwnerSurvived || !exited
    }
  } catch (error) {
    // Preserve endpoint probing below when the PID record cannot be inspected.
    rethrowIfDaemonRuntimeOwnershipUncertain(error)
  }

  if (liveOwnerSurvived) {
    // Keep the exclusive PID claim when shutdown cannot establish absence.
    return { killed: killedDaemon, liveOwnerSurvived }
  }

  // Fence removal to the inspected record so a concurrent replacement keeps its ownership.
  if (recordedOwner) {
    await verifyDaemonRuntimeOwner()
    daemonRuntimeOwner.throwIfAborted()
    unlinkOwnedDaemonPidFile(pidPath, recordedOwner.pid, recordedOwner.launchNonce)
  }

  // Only publishers replace dead endpoints; this probe is advisory and never removes another daemon's name.
  const endpointOutcome = await probeEndpoint(socketPath)
  daemonRuntimeOwner.throwIfAborted()
  // A replacement cannot publish over a retained malformed record, so an inconclusive probe declines it.
  if (endpointOutcome === 'connected' || (malformedRecord && endpointOutcome === 'unknown')) {
    return { killed: killedDaemon, liveOwnerSurvived: true }
  }
  if (malformedRecord && endpointIsProvenDead(endpointOutcome)) {
    await verifyDaemonRuntimeOwner()
    daemonRuntimeOwner.throwIfAborted()
    // A publishing daemon's record is empty until written, so reclaim malformed records only once its endpoint is dead.
    unlinkDaemonPidFileWhen(pidPath, (content) => parseDaemonPidFile(content) === null)
  }
  return { killed: killedDaemon, liveOwnerSurvived }
}

/** On failure, signal child.pid: systemd-run --scope execs the daemon in place, without an intermediate child. */
export async function terminateLaunchedDaemonChild(child: ChildProcess): Promise<void> {
  try {
    await verifyDaemonRuntimeOwner()
    daemonRuntimeOwner.throwIfAborted()
    if (childProcessHasExited(child)) {
      return
    }
    await new Promise<void>((resolve, reject) => {
      let gracefulTimer: ReturnType<typeof setTimeout>
      let forcedTimer: ReturnType<typeof setTimeout> | undefined
      let settled = false
      const finish = (error?: unknown): void => {
        if (settled) {
          return
        }
        settled = true
        unsubscribeOwnerLoss()
        clearTimeout(gracefulTimer)
        if (forcedTimer) {
          clearTimeout(forcedTimer)
        }
        child.off('exit', onExit)
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }
      const onExit = (): void => finish()
      const unsubscribeOwnerLoss = onDaemonRuntimeOwnerLoss(() => finish(daemonRuntimeOwner.reason))
      child.on('exit', onExit)
      gracefulTimer = setTimeout(() => void force(), DAEMON_CHILD_TERMINATION_GRACE_MS)
      async function force(): Promise<void> {
        try {
          await verifyDaemonRuntimeOwner()
          daemonRuntimeOwner.throwIfAborted()
        } catch (error) {
          finish(error)
          return
        }
        if (settled) {
          return
        }
        if (child.pid) {
          try {
            process.kill(child.pid, 'SIGKILL')
          } catch (error) {
            finish(isNoSuchProcessError(error) ? undefined : error)
            return
          }
        }
        if (!settled) {
          forcedTimer = setTimeout(
            () => finish(new Error('Daemon did not exit after SIGKILL')),
            DAEMON_CHILD_FORCE_EXIT_WAIT_MS
          )
        }
      }
      if (child.pid) {
        try {
          process.kill(child.pid, 'SIGTERM')
        } catch (error) {
          finish(isNoSuchProcessError(error) ? undefined : error)
        }
      } else {
        finish()
      }
    })
  } finally {
    if (child.connected) {
      child.disconnect()
    }
    child.unref()
  }
}
