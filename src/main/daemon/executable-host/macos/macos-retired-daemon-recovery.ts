import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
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

async function endpointWasRetired(job: RetiredMacDaemonJob): Promise<boolean> {
  if (!(await pidRecordWasRetired(job.pidPath))) {
    return false
  }
  const socketsToProveDead = [job.socketPath]
  // A handover-born daemon drops its staging files on rebind; verify it does not own the canonical endpoint.
  if (job.pidPath !== job.canonicalPidPath) {
    try {
      const parsed = parseDaemonPidFile(await readFile(job.canonicalPidPath, 'utf8'))
      if (!parsed || (parsed.pid === job.pid && parsed.launchNonce === job.launchNonce)) {
        return false
      }
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) {
        return false
      }
      // Missing canonical PID alone does not prove retirement: a handover-born daemon may still own the canonical socket.
      socketsToProveDead.push(job.canonicalSocketPath)
    }
  }
  for (const socketPath of socketsToProveDead) {
    if (!endpointIsProvenDead(await probeSocketConnect(socketPath))) {
      return false
    }
  }
  return true
}

/** Refuse sweeping a retired daemon whose descendant tree still parents the live detached orca-terminal-host. */
async function snapshotContainsDetachedTerminalHost(
  runtimeDir: string,
  descendants: readonly { pid: number }[]
): Promise<boolean> {
  if (descendants.length === 0) {
    return false
  }
  try {
    const raw = await readFile(join(runtimeDir, 'pty-host-v1.pid'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    const hostPid =
      typeof parsed === 'object' &&
      parsed !== null &&
      'pid' in parsed &&
      typeof parsed.pid === 'number'
        ? parsed.pid
        : null
    return hostPid === null || descendants.some((entry) => entry.pid === hostPid)
  } catch (error) {
    return !hasErrorCode(error, 'ENOENT')
  }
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
  if (await snapshotContainsDetachedTerminalHost(runtimeDir, snapshot.descendants)) {
    return false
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
  const targets: { version: number; labelSuffix?: string }[] = (
    await listMacDaemonJobVersions(userDataPath)
  ).map((version) => ({ version }))
  for (const label of await listMacHandoverDaemonJobLabels(userDataPath)) {
    const version = Number(/\.v([1-9]\d*)\.primary-ho$/.exec(label)?.[1])
    if (Number.isSafeInteger(version)) {
      targets.push({ version, labelSuffix: 'primary-ho' })
    }
  }
  for (const { version, labelSuffix } of targets) {
    const job = await readMacDaemonRecoveryJob(userDataPath, runtimeDir, version, labelSuffix)
    if (job) {
      await recoverJob(job, userDataPath, runtimeDir)
    }
  }
}
