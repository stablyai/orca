import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { getPsProcessIdentityAsync } from '../../endpoint/identity/daemon-process-identity-query'
import { inspectProcessLiveness } from '../../endpoint/identity/daemon-process-inspection'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { macDaemonJobLabel } from './macos-daemon-job-label'
import { readMacDaemonStartupJobState } from './macos-daemon-job-state'
import { listRunningMacPrimaryJobs, readMacDaemonRecoveryJob } from './macos-retired-daemon-jobs'
import {
  isRetiredMacDaemonEndpointRetired,
  recoverRetiredMacDaemonJob
} from './macos-retired-daemon-recovery'

export class RetiredMacPrimaryBlockedError extends Error {}

export type RetiredMacPrimary = {
  protocol: number
  suffix: 'primary-ho' | undefined
  owner: DaemonEndpointIdentity
}

function canInspectMacPrimaries(): boolean {
  return (
    process.platform === 'darwin' && process.type === 'browser' && getAppEnvironment().isPackaged()
  )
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

/** Explicit Restart covers both primary slots across all supported protocols. */
export async function discoverRetiredMacPrimaries(): Promise<RetiredMacPrimary[] | undefined> {
  if (!canInspectMacPrimaries()) {
    return undefined
  }
  const userDataPath = getAppEnvironment().getPath('userData')
  const dir = getDaemonRuntimeDirPath()
  const retired: RetiredMacPrimary[] = []
  for (const { protocol, suffix, pid } of await listRunningMacPrimaryJobs(userDataPath)) {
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
      if (owner.pid !== pid) {
        throw new DaemonEndpointOwnershipError(
          'The macOS terminal service changed during discovery'
        )
      }
      retired.push({ protocol, suffix, owner })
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

export async function recoverConfirmedMacPrimaries(
  runtimeDir: string,
  confirmed: readonly RetiredMacPrimary[],
  isCanceled: () => boolean
): Promise<RetiredMacPrimary[] | undefined> {
  const userDataPath = getAppEnvironment().getPath('userData')
  const preserved: RetiredMacPrimary[] = []
  for (const primary of confirmed) {
    const { protocol, suffix, owner } = primary
    const blocksLaunch = blocksPrimaryLaunch(protocol, suffix)
    const recovered = await recoverRetiredMacDaemonJob(userDataPath, runtimeDir, protocol, suffix, {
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
    if (!blocksLaunch && inspectProcessLiveness(owner.pid).status === 'exited') {
      const label = macDaemonJobLabel(userDataPath, protocol, suffix)
      const state = await readMacDaemonStartupJobState(`gui/${process.getuid?.()}/${label}`)
      if (state === 'stopped' || state === 'missing') {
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
  // Check after recovery in case another approved job just released the standby slot.
  if (preserved.some(({ protocol, suffix }) => blocksPrimaryLaunch(protocol, suffix))) {
    const standby = macDaemonJobLabel(userDataPath, PROTOCOL_VERSION, 'primary-ho')
    const state = await readMacDaemonStartupJobState(`gui/${process.getuid?.()}/${standby}`)
    if (state !== 'missing' && state !== 'stopped') {
      throw new RetiredMacPrimaryBlockedError('No free macOS terminal service slot for restart')
    }
  }
  return preserved.length ? preserved : undefined
}
