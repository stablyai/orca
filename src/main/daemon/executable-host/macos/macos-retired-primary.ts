import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { getPsProcessIdentityAsync } from '../../endpoint/identity/daemon-process-identity-query'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { readMacDaemonRecoveryJob } from './macos-retired-daemon-jobs'
import {
  isRetiredMacDaemonEndpointRetired,
  recoverRetiredMacDaemonJob
} from './macos-retired-daemon-recovery'

export class RetiredMacPrimaryBlockedError extends Error {}

/** A retired launchd job has no endpoint identity to authenticate. Pin its exact label, nonce and process start. */
export async function discoverRetiredMacPrimary(
  runtimeDir?: string
): Promise<DaemonEndpointIdentity | null> {
  if (
    process.platform !== 'darwin' ||
    process.type !== 'browser' ||
    !getAppEnvironment().isPackaged()
  ) {
    return null
  }
  return discoverRetiredMacDaemon(
    getAppEnvironment().getPath('userData'),
    runtimeDir ?? getDaemonRuntimeDirPath()
  )
}

export async function discoverRetiredMacDaemon(
  userDataPath: string,
  dir: string,
  suffix?: string
): Promise<DaemonEndpointIdentity | null> {
  const readJob = () => readMacDaemonRecoveryJob(userDataPath, dir, PROTOCOL_VERSION, suffix)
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

export async function recoverConfirmedMacPrimary(
  runtimeDir: string,
  current: DaemonEndpointIdentity | null,
  confirmed: DaemonEndpointIdentity | undefined,
  isCanceled: () => boolean
): Promise<void> {
  if (
    !current ||
    !confirmed ||
    !sameEndpointIdentity(current, confirmed) ||
    !(await recoverRetiredMacDaemonJob(
      getAppEnvironment().getPath('userData'),
      runtimeDir,
      PROTOCOL_VERSION,
      undefined,
      { owner: confirmed, isCanceled }
    ))
  ) {
    throw new DaemonEndpointOwnershipError(
      'The retired macOS terminal service changed before restart'
    )
  }
}
