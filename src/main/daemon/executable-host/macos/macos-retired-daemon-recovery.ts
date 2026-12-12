import { lstat, readFile } from 'node:fs/promises'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { captureDescendantSnapshot } from '../../../pty/process-retirement/pty-descendant-termination'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import { parseDaemonPidFile } from '../../endpoint/identity/daemon-pid-file-parse'
import { getPsProcessIdentityAsync } from '../../endpoint/identity/daemon-process-identity-query'
import {
  hasErrorCode,
  inspectProcessLiveness
} from '../../endpoint/identity/daemon-process-inspection'
import { releaseMacDaemonJob } from './macos-daemon-job-state'
import {
  listMacDaemonJobVersions,
  listMacHandoverDaemonJobLabels,
  readMacDaemonRecoveryJob,
  type RetiredMacDaemonJob
} from './macos-retired-daemon-jobs'
import { terminateShutdownDescendants } from '../../sessions/terminal-descendant-shutdown'

async function pidRecordWasRetired(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    return hasErrorCode(error, 'ENOENT')
  }
}

async function canonicalEndpointOwnedByJob(job: RetiredMacDaemonJob): Promise<boolean> {
  try {
    const raw = await readFile(job.canonicalPidPath, 'utf8')
    const parsed = parseDaemonPidFile(raw)
    // Treat unreadable/corrupt canonical pid records conservatively as still owned.
    return !parsed || (parsed.pid === job.pid && parsed.launchNonce === job.launchNonce)
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      return true
    }
    // Missing canonical PID alone does not prove retirement: a handover-born daemon may still own the canonical socket.
    return !endpointIsProvenDead(await probeSocketConnect(job.canonicalSocketPath))
  }
}

async function endpointWasRetired(job: RetiredMacDaemonJob): Promise<boolean> {
  if (
    !(await pidRecordWasRetired(job.pidPath)) ||
    !endpointIsProvenDead(await probeSocketConnect(job.socketPath))
  ) {
    return false
  }
  // A handover-born daemon drops its staging files on rebind; verify it does not own the canonical endpoint.
  if (job.pidPath !== job.canonicalPidPath && (await canonicalEndpointOwnedByJob(job))) {
    return false
  }
  return true
}

async function sameJob(
  job: RetiredMacDaemonJob,
  userDataPath: string,
  runtimeDir: string
): Promise<boolean> {
  const current = await readMacDaemonRecoveryJob(
    userDataPath,
    runtimeDir,
    job.protocolVersion,
    job.labelSuffix
  )
  return current?.pid === job.pid && current.launchNonce === job.launchNonce
}

async function recoverJob(
  job: RetiredMacDaemonJob,
  userDataPath: string,
  runtimeDir: string
): Promise<boolean> {
  if (!(await endpointWasRetired(job))) {
    return false
  }
  const identity = await getPsProcessIdentityAsync(job.pid)
  // Newly bootstrapping services may not have published their endpoint yet.
  if (!identity?.startedAtMs || Date.now() - identity.startedAtMs < 10_000) {
    return false
  }
  if (!(await sameJob(job, userDataPath, runtimeDir))) {
    return false
  }
  const beforeCapture = await getPsProcessIdentityAsync(job.pid)
  if (beforeCapture?.startedAtMs !== identity.startedAtMs) {
    return false
  }
  // Capture children before signalling so the daemon can reap them while exits are verified.
  const snapshot = await captureDescendantSnapshot(job.pid)
  if (
    !snapshot?.root ||
    Date.parse(snapshot.root.startedAt) !== identity.startedAtMs ||
    !(await sameJob(job, userDataPath, runtimeDir)) ||
    !(await endpointWasRetired(job))
  ) {
    throw new Error('Could not verify the retired macOS terminal service for recovery')
  }
  const verdict = await terminateShutdownDescendants(snapshot, false)
  if (verdict !== 'exited') {
    throw new Error(`Retired macOS terminal service descendants are ${verdict}`)
  }
  const remaining = await getPsProcessIdentityAsync(job.pid)
  if (remaining?.startedAtMs === identity.startedAtMs) {
    try {
      process.kill(job.pid, 'SIGKILL')
    } catch (error) {
      if (!hasErrorCode(error, 'ESRCH')) {
        throw error
      }
    }
  } else if (inspectProcessLiveness(job.pid).status !== 'exited') {
    throw new Error('Retired macOS terminal service changed during recovery')
  }
  if (!(await releaseMacDaemonJob(job.service, Date.now() + 3_000))) {
    throw new Error('Could not release the retired macOS terminal service registration')
  }
  console.info(
    `[daemon] Recovered retired macOS terminal service protocol=${job.protocolVersion} pid=${job.pid} descendants=${snapshot.descendants.length}`
  )
  return true
}

/** Recover a verified retired service; false means no safe target was established. */
export async function recoverRetiredMacDaemonJob(
  userDataPath: string,
  runtimeDir: string,
  protocolVersion: number,
  labelSuffix?: string
): Promise<boolean> {
  const job = await readMacDaemonRecoveryJob(userDataPath, runtimeDir, protocolVersion, labelSuffix)
  return job ? recoverJob(job, userDataPath, runtimeDir) : false
}

/** Explicit Restart only: healthy legacy daemons and newer app protocols retain their sessions. */
export async function recoverRetiredMacDaemonJobs(runtimeDir: string): Promise<void> {
  if (
    process.platform !== 'darwin' ||
    process.type !== 'browser' ||
    !getAppEnvironment().isPackaged()
  ) {
    return
  }
  const userDataPath = getAppEnvironment().getPath('userData')
  for (const version of await listMacDaemonJobVersions(userDataPath)) {
    const job = await readMacDaemonRecoveryJob(userDataPath, runtimeDir, version)
    if (job) {
      await recoverJob(job, userDataPath, runtimeDir)
    }
  }
  for (const label of await listMacHandoverDaemonJobLabels(userDataPath)) {
    const version = Number(/\.v([1-9]\d*)\.primary-ho$/.exec(label)?.[1])
    if (!Number.isSafeInteger(version)) {
      continue
    }
    const job = await readMacDaemonRecoveryJob(userDataPath, runtimeDir, version, 'primary-ho')
    if (job) {
      await recoverJob(job, userDataPath, runtimeDir)
    }
  }
}
