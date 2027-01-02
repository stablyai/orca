import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import {
  readDaemonPidRecordAsync,
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import { getPsProcessIdentityAsync } from '../../endpoint/identity/daemon-process-identity-query'
import { inspectProcessLiveness } from '../../endpoint/identity/daemon-process-inspection'
import { START_TIME_TOLERANCE_MS } from '../../endpoint/identity/daemon-process-start-time'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import { getDaemonPidPath } from '../../launch/daemon-spawner'
import { DaemonStartError } from '../../launch/daemon-start-error'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from '../../launch/daemon-shutdown-deadline'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { CHATS_ASIDE_ADDRESS_COUNT, PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { macDaemonJobLabel } from './macos-daemon-job-label'
import { readMacDaemonStartupJobState, releaseMacDaemonJob } from './macos-daemon-job-state'
import { listRunningMacPrimaryJobs, readMacDaemonRecoveryJob } from './macos-retired-daemon-jobs'
import {
  canInspectMacPrimaries,
  isRetiredMacDaemonEndpointRetired,
  recoverRetiredMacDaemonJob,
  retiredMacDaemonHoldsTerminalHost
} from './macos-retired-daemon-recovery'

export class RetiredMacPrimaryBlockedError extends DaemonStartError {
  constructor(message: string) {
    super('launchd_slot_busy', message)
  }
}

export type RetiredMacPrimary = {
  protocol: number
  suffix: 'primary-ho' | undefined
  owner: DaemonEndpointIdentity
  /** Its terminal host protects it, so the confirmation says it keeps running and Restart leaves it. */
  kept?: boolean
}

function blocksPrimaryLaunch(protocol: number, suffix: RetiredMacPrimary['suffix']): boolean {
  return protocol === PROTOCOL_VERSION && !suffix
}

/** Only the current primary label can block a normal launch. */
export async function discoverRetiredMacPrimary(
  runtimeDir?: string
): Promise<DaemonEndpointIdentity | null> {
  if (!canInspectMacPrimaries()) {
    return null
  }
  return discoverRetiredMacDaemon(
    getAppEnvironment().getPath('userData'),
    runtimeDir ?? getDaemonRuntimeDirPath()
  )
}

const isAmong = (asides: readonly DaemonPidOwner[], owner: DaemonEndpointIdentity): boolean =>
  asides.some((aside) => aside.pid === owner.pid && aside.launchNonce === owner.launchNonce)

/** Daemons of this protocol that gave their address to a successor but still host chats. */
async function readMovedAside(runtimeDir: string, protocol: number): Promise<DaemonPidOwner[]> {
  const records = await Promise.all(
    Array.from({ length: CHATS_ASIDE_ADDRESS_COUNT }, (_, index) =>
      readDaemonPidRecordAsync(getDaemonPidPath(runtimeDir, protocol - 1 - index))
    )
  )
  return records.filter((record) => record !== null)
}

/** Whether the primary slot belongs to a daemon that moved aside. */
export async function hasMacPrimaryMovedAside(runtimeDir: string): Promise<boolean> {
  const asides = await readMovedAside(runtimeDir, PROTOCOL_VERSION)
  if (asides.length === 0) {
    return false
  }
  const owner = await discoverRetiredMacPrimary(runtimeDir).catch(() => null)
  return owner !== null && isAmong(asides, owner)
}

/** Explicit Restart covers both primary slots across all supported protocols. */
export async function discoverRetiredMacPrimaries(): Promise<RetiredMacPrimary[] | undefined> {
  if (!canInspectMacPrimaries()) {
    return undefined
  }
  const userDataPath = getAppEnvironment().getPath('userData')
  const dir = getDaemonRuntimeDirPath()
  const retired: RetiredMacPrimary[] = []
  const jobs = await listRunningMacPrimaryJobs(userDataPath).catch((error: unknown) => {
    console.warn('[daemon] Could not list macOS services, checking current primary slots', error)
    return [
      { protocol: PROTOCOL_VERSION, suffix: undefined, pid: undefined },
      { protocol: PROTOCOL_VERSION, suffix: 'primary-ho' as const, pid: undefined }
    ]
  })
  for (const { protocol, suffix, pid } of jobs) {
    const owner = await discoverRetiredMacDaemon(userDataPath, dir, suffix, protocol).catch(
      (error: unknown) => {
        if (
          blocksPrimaryLaunch(protocol, suffix) ||
          error instanceof DaemonEndpointOwnershipError
        ) {
          throw error
        }
        console.warn('[daemon] Retired macOS terminal service inspection failed', error)
        return null
      }
    )
    if (owner) {
      if (pid !== undefined && owner.pid !== pid) {
        throw new DaemonEndpointOwnershipError(
          'The macOS terminal service changed during discovery'
        )
      }
      // Orca still reaches a daemon that moved aside, so Restart leaves it out.
      if (isAmong(await readMovedAside(dir, protocol), owner)) {
        continue
      }
      const kept = await retiredMacDaemonHoldsTerminalHost(owner.pid, dir).catch(() => false)
      retired.push({ protocol, suffix, owner, ...(kept ? { kept } : {}) })
    }
  }
  return retired.length ? retired : undefined
}

export async function discoverRetiredMacDaemon(
  userDataPath: string,
  dir: string,
  suffix?: string,
  protocol = PROTOCOL_VERSION
): Promise<DaemonEndpointIdentity | null> {
  const readJob = () => readMacDaemonRecoveryJob(userDataPath, dir, protocol, suffix)
  const job = await readJob()
  if (!job || !(await isRetiredMacDaemonEndpointRetired(job))) {
    return null
  }
  const startedAtMs = (await getPsProcessIdentityAsync(job.pid))?.startedAtMs
  if (!startedAtMs || Date.now() - startedAtMs < 10_000) {
    return null
  }
  const current = await readJob()
  return current?.pid === job.pid && current.launchNonce === job.launchNonce
    ? { pid: job.pid, launchNonce: job.launchNonce, startedAtMs }
    : null
}

async function hasRetiredMacPrimaryEnded({
  protocol,
  suffix,
  owner
}: RetiredMacPrimary): Promise<boolean> {
  if (inspectProcessLiveness(owner.pid).status !== 'exited') {
    return false
  }
  const label = macDaemonJobLabel(getAppEnvironment().getPath('userData'), protocol, suffix)
  const state = await readMacDaemonStartupJobState(`gui/${process.getuid?.()}/${label}`)
  return state === 'stopped' || state === 'missing'
}

/** A service the user was told keeps running needs nothing once it ended, so it can't make their answer outdated. */
export async function withoutEndedKeptMacPrimaries(
  confirmed: readonly RetiredMacPrimary[]
): Promise<readonly RetiredMacPrimary[] | undefined> {
  const left: RetiredMacPrimary[] = []
  for (const primary of confirmed) {
    if (!primary.kept || !(await hasRetiredMacPrimaryEnded(primary))) {
      left.push(primary)
    }
  }
  return left.length ? left : undefined
}

async function isApprovedStandby(
  userDataPath: string,
  runtimeDir: string,
  owner: DaemonEndpointIdentity
): Promise<boolean> {
  const job = await readMacDaemonRecoveryJob(
    userDataPath,
    runtimeDir,
    PROTOCOL_VERSION,
    'primary-ho'
  )
  if (job?.pid !== owner.pid || job.launchNonce !== owner.launchNonce) {
    return false
  }
  const start = (await getPsProcessIdentityAsync(job.pid))?.startedAtMs
  return !!start && Math.abs(start - owner.startedAtMs) <= START_TIME_TOLERANCE_MS
}

export async function recoverConfirmedMacPrimaries(
  runtimeDir: string,
  confirmed: readonly RetiredMacPrimary[],
  isCanceled: () => boolean,
  currentOwner?: DaemonEndpointIdentity
): Promise<{ preserved?: RetiredMacPrimary[]; releaseStandby?: () => Promise<void> }> {
  const userDataPath = getAppEnvironment().getPath('userData')
  const preserved: RetiredMacPrimary[] = []
  for (const primary of confirmed) {
    const { protocol, suffix, owner } = primary
    const blocksLaunch = blocksPrimaryLaunch(protocol, suffix)
    // The user was told this one keeps running, so it stays even if its terminal host has since left.
    const recovered = primary.kept
      ? false
      : await recoverRetiredMacDaemonJob(userDataPath, runtimeDir, protocol, suffix, {
          owner,
          isCanceled,
          exactStart: true
        }).catch((error: unknown) => {
          if (blocksLaunch || isCanceled() || error instanceof DaemonEndpointOwnershipError) {
            throw error
          }
          console.warn('[daemon] Retired macOS terminal service recovery failed', error)
          return false
        })
    if (isCanceled()) {
      throw new Error('Daemon restart canceled during shutdown')
    }
    if (recovered) {
      continue
    }
    if ((primary.kept || !blocksLaunch) && inspectProcessLiveness(owner.pid).status === 'exited') {
      if (await hasRetiredMacPrimaryEnded(primary)) {
        continue
      }
    } else {
      // An unchanged job can still parent a protected detached terminal host.
      const current = await discoverRetiredMacDaemon(userDataPath, runtimeDir, suffix, protocol)
      if (current && sameEndpointIdentity(owner, current)) {
        preserved.push(primary)
        continue
      }
    }
    throw new DaemonEndpointOwnershipError(
      'The retired macOS terminal service changed before restart'
    )
  }
  if (!preserved.some(({ protocol, suffix }) => blocksPrimaryLaunch(protocol, suffix))) {
    return preserved.length ? { preserved } : {}
  }
  // The approved live daemon can occupy the only usable slot until its shutdown.
  const standby = macDaemonJobLabel(userDataPath, PROTOCOL_VERSION, 'primary-ho')
  const service = `gui/${process.getuid?.()}/${standby}`
  const state = await readMacDaemonStartupJobState(service)
  if (state === 'missing' || state === 'stopped') {
    return { preserved }
  }
  if (
    state !== 'running' ||
    !currentOwner ||
    !(await isApprovedStandby(userDataPath, runtimeDir, currentOwner))
  ) {
    throw new RetiredMacPrimaryBlockedError('No free macOS terminal service slot for restart')
  }
  return {
    preserved,
    releaseStandby: async () => {
      const deadline = Date.now() + DAEMON_SHUTDOWN_TIMEOUT_MS
      if (!(await releaseMacDaemonJob(service, deadline, isCanceled))) {
        throw new RetiredMacPrimaryBlockedError('Could not release the macOS terminal service slot')
      }
    }
  }
}
