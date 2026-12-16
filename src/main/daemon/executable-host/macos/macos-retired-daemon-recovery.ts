import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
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
import { sendDaemonHello } from '../../transport/client/daemon-client-hello-handshake'
import { releaseMacDaemonJob } from './macos-daemon-job-state'
import {
  listMacDaemonJobVersions,
  listMacHandoverDaemonJobLabels,
  readMacDaemonRecoveryJob,
  type RetiredMacDaemonJob
} from './macos-retired-daemon-jobs'
import { terminateShutdownDescendants } from '../../sessions/terminal-descendant-shutdown'

const CANONICAL_OWNER_VERIFY_TIMEOUT_MS = 1_500

async function pidRecordWasRetired(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    return hasErrorCode(error, 'ENOENT')
  }
}

function connectControlVerifySocket(socketPath: string, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path: socketPath })
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      socket.off('connect', onConnect)
      socket.off('error', onError)
    }
    const onConnect = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(socket)
    }
    const onError = (error: Error): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      socket.destroy()
      reject(error)
    }
    const timer = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      socket.destroy()
      reject(new Error('Timed out connecting to canonical daemon socket'))
    }, timeoutMs)
    timer.unref?.()
    socket.on('connect', onConnect)
    socket.on('error', onError)
  })
}

async function canonicalSocketOwnedByDifferentDaemon(
  job: RetiredMacDaemonJob,
  expectedPid: number,
  expectedLaunchNonce: string
): Promise<boolean> {
  const probe = await probeSocketConnect(job.canonicalSocketPath)
  if (endpointIsProvenDead(probe)) {
    return true
  }
  if (probe !== 'connected') {
    return false
  }
  // Control-only hello verifies the live listener without completing an authenticated pair
  // (a full control+stream pair would arm retirementRequested and trigger idle shutdown on disconnect).
  const deadlineMs = performance.now() + CANONICAL_OWNER_VERIFY_TIMEOUT_MS
  let socket: Socket | null = null
  try {
    const token = (await readFile(job.canonicalTokenPath, 'utf8')).trim()
    if (!token) {
      return false
    }
    socket = await connectControlVerifySocket(
      job.canonicalSocketPath,
      Math.max(1, Math.ceil(deadlineMs - performance.now()))
    )
    const outcome = await sendDaemonHello({
      socket,
      token,
      role: 'control',
      timeoutMs: Math.max(1, Math.ceil(deadlineMs - performance.now())),
      protocolVersion: job.protocolVersion,
      clientId: `mac-slot-verify-${randomUUID()}`
    })
    const identity = outcome.identity
    return Boolean(
      identity &&
      identity.pid === expectedPid &&
      identity.launchNonce === expectedLaunchNonce &&
      identity.pid !== job.pid &&
      identity.launchNonce !== job.launchNonce
    )
  } catch {
    return false
  } finally {
    socket?.destroy()
  }
}

/**
 * Proves a launchd daemon job no longer owns its launch or canonical endpoint, including primary-slot
 * jobs superseded by a handover-born daemon that rebound canonicalPidPath/canonicalSocketPath.
 */
export async function isRetiredMacDaemonEndpointRetired(
  job: RetiredMacDaemonJob
): Promise<boolean> {
  if (job.pidPath !== job.canonicalPidPath) {
    if (
      !(await pidRecordWasRetired(job.pidPath)) ||
      !endpointIsProvenDead(await probeSocketConnect(job.socketPath))
    ) {
      return false
    }
  }
  try {
    const parsed = parseDaemonPidFile(await readFile(job.canonicalPidPath, 'utf8'))
    if (
      !parsed ||
      !parsed.launchNonce ||
      parsed.pid === job.pid ||
      parsed.launchNonce === job.launchNonce
    ) {
      return false
    }
    return await canonicalSocketOwnedByDifferentDaemon(job, parsed.pid, parsed.launchNonce)
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      return false
    }
    return endpointIsProvenDead(await probeSocketConnect(job.canonicalSocketPath))
  }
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
  if (!(await isRetiredMacDaemonEndpointRetired(job))) {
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
    !(await isRetiredMacDaemonEndpointRetired(job))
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
