import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { CHATS_ASIDE_ADDRESS_COUNT, PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { START_TIME_TOLERANCE_MS } from '../../endpoint/identity/daemon-process-start-time'
import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { captureDescendantSnapshot } from '../../../pty/process-retirement/pty-descendant-termination'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import { parseDaemonPidFile } from '../../endpoint/identity/daemon-pid-file-parse'
import { getPsProcessIdentityAsync } from '../../endpoint/identity/daemon-process-identity-query'
import { inspectProcessLiveness } from '../../endpoint/identity/daemon-process-inspection'
import { sendDaemonHello } from '../../transport/client/daemon-client-hello-handshake'
import { getDaemonPidPath } from '../../launch/daemon-spawner'
import { removeBunDaemonRun } from '../../launch/bun-daemon-run-record'
import { waitForTargetProcessExit } from '../../launch/daemon-process-exit-probe'
import { MAC_PRIMARY_SLOTS } from './macos-daemon-job-label'
import { releaseMacDaemonJob } from './macos-daemon-job-state'
import { readMacDaemonRecoveryJob, type RetiredMacDaemonJob } from './macos-retired-daemon-jobs'
import { readDetachedTerminalHostPids } from '../../../pty/rust-pty-host/rust-pty-host-pid-files'
import { terminateShutdownDescendants } from '../../sessions/terminal-descendant-shutdown'
import { hasErrorCode, isFileMissing } from '#shared/errors/errno-code'

const CANONICAL_OWNER_VERIFY_TIMEOUT_MS = 1_500
const KILL_EXIT_WAIT_MS = 1_000

async function pidRecordWasRetired(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    return isFileMissing(error)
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
  if (
    job.pidPath !== job.canonicalPidPath &&
    (!(await pidRecordWasRetired(job.pidPath)) ||
      !endpointIsProvenDead(await probeSocketConnect(job.socketPath)))
  ) {
    return false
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
    if (!isFileMissing(error)) {
      return false
    }
    return endpointIsProvenDead(await probeSocketConnect(job.canonicalSocketPath))
  }
}

/** Refuse sweeping a retired daemon whose descendant tree still parents any live detached orca-terminal-host. */
async function snapshotContainsDetachedTerminalHost(
  runtimeDir: string,
  descendants: readonly { pid: number }[]
): Promise<boolean> {
  if (descendants.length === 0) {
    return false
  }
  const hostPids = await readDetachedTerminalHostPids(runtimeDir)
  return hostPids === null || hostPids.some((pid) => descendants.some((entry) => entry.pid === pid))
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

/** Whether Restart would leave this retired service running to protect the terminals in its host. */
export async function retiredMacDaemonHoldsTerminalHost(
  pid: number,
  runtimeDir: string
): Promise<boolean> {
  const snapshot = await captureDescendantSnapshot(pid)
  return !!snapshot && snapshotContainsDetachedTerminalHost(runtimeDir, snapshot.descendants)
}

export type MacRecoveryApproval = {
  owner: DaemonEndpointIdentity
  isCanceled: () => boolean
  /** A retired service's start comes directly from ps, without a hello timestamp's rounding error. */
  exactStart?: boolean
}

/** It gave its address to a successor but still hosts chats, so it may lose its slot and never its life. */
export async function hostsChatsAside(
  runtimeDir: string,
  protocolVersion: number,
  launchNonce: string
): Promise<boolean> {
  const mayBeAt = async (aside: number): Promise<boolean> => {
    try {
      const record = parseDaemonPidFile(await readFile(getDaemonPidPath(runtimeDir, aside), 'utf8'))
      // A record that cannot be read may name this very daemon.
      return !record || record.launchNonce === launchNonce
    } catch (error) {
      return !isFileMissing(error)
    }
  }
  const answers = await Promise.all(
    Array.from({ length: CHATS_ASIDE_ADDRESS_COUNT }, (_, index) =>
      mayBeAt(protocolVersion - 1 - index)
    )
  )
  return answers.includes(true)
}

async function recoverJob(
  job: RetiredMacDaemonJob,
  userDataPath: string,
  runtimeDir: string,
  { owner, isCanceled, exactStart }: MacRecoveryApproval
): Promise<boolean> {
  if (
    isCanceled() ||
    owner.pid !== job.pid ||
    owner.launchNonce !== job.launchNonce ||
    !Number.isFinite(owner.startedAtMs) ||
    owner.startedAtMs <= 0 ||
    (await hostsChatsAside(runtimeDir, job.protocolVersion, job.launchNonce)) ||
    !(await isRetiredMacDaemonEndpointRetired(job))
  ) {
    return false
  }
  const identity = await getPsProcessIdentityAsync(job.pid)
  // Newly bootstrapping services may not have published their endpoint yet.
  if (
    !identity?.startedAtMs ||
    Math.abs(identity.startedAtMs - owner.startedAtMs) >
      (exactStart ? 0 : START_TIME_TOLERANCE_MS) ||
    Date.now() - identity.startedAtMs < 10_000
  ) {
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
  const stillApproved = async () =>
    !isCanceled() &&
    (await isRetiredMacDaemonEndpointRetired(job)) &&
    (await sameJob(job, userDataPath, runtimeDir)) &&
    (await getPsProcessIdentityAsync(job.pid))?.startedAtMs === identity.startedAtMs &&
    !isCanceled()
  if (!(await stillApproved())) {
    return false
  }
  const verdict = await terminateShutdownDescendants(snapshot, false, isCanceled)
  if (verdict !== 'exited') {
    throw new Error(`Retired macOS terminal service descendants are ${verdict}`)
  }
  if (await stillApproved()) {
    try {
      process.kill(job.pid, 'SIGKILL')
      // Its own record would otherwise count as a crash; one that survives keeps it.
      if (await waitForTargetProcessExit(job.pid, owner, KILL_EXIT_WAIT_MS)) {
        await removeBunDaemonRun(runtimeDir, job.launchNonce)
      }
    } catch (error) {
      if (!hasErrorCode(error, 'ESRCH')) {
        throw error
      }
    }
  } else if (inspectProcessLiveness(job.pid).status !== 'exited') {
    throw new Error('Retired macOS terminal service changed during recovery')
  }
  if (isCanceled() || !(await releaseMacDaemonJob(job.service, Date.now() + 3_000, isCanceled))) {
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
  labelSuffix: string | undefined,
  approval: MacRecoveryApproval
): Promise<boolean> {
  if (approval.isCanceled()) {
    return false
  }
  const job = await readMacDaemonRecoveryJob(userDataPath, runtimeDir, protocolVersion, labelSuffix)
  return job ? recoverJob(job, userDataPath, runtimeDir, approval) : false
}

export function canInspectMacPrimaries(): boolean {
  return (
    process.platform === 'darwin' &&
    (process.type === 'browser' || process.type === 'utility') &&
    getAppEnvironment().isPackaged()
  )
}

/** The authenticated current owner may have retired during the shutdown RPC. */
export async function recoverRetiredMacDaemonOwner(
  runtimeDir: string,
  approval: MacRecoveryApproval
): Promise<void> {
  if (!canInspectMacPrimaries()) {
    return
  }
  const userDataPath = getAppEnvironment().getPath('userData')
  for (const suffix of MAC_PRIMARY_SLOTS) {
    if (
      await recoverRetiredMacDaemonJob(userDataPath, runtimeDir, PROTOCOL_VERSION, suffix, approval)
    ) {
      return
    }
  }
}
