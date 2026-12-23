import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { isWslHostRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  readWslDistroRegistryId,
  readWslDistroRegistryIdShared
} from '../discovery/wsl-distro-registry-id'
import { deferUntilWslDistroRunning } from '../discovery/wsl-background-distro-gate'
import { sameWslDistro } from './wsl-host-add-admission'
import type { WslHostServiceDependencies } from './wsl-host-connector-contract'
import {
  WslOrcadConnectionSupersededError,
  WslOrcadLaunchDeferredError,
  WslOrcadNotInstalledError
} from '../orcad/wsl-orcad-connection-errors'
import { OrcadHostUnsupportedError } from '../../orcad/diagnostics/orcad-host-unavailable'
import { orcadLaunchBlockedCause } from '../../managed-server/activation/orcad-launch-blocked'
import {
  OrcadManagedIdentityError,
  OrcadManagedPairingRejectedError
} from '../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import { OrcadManagedPairingRepairFailedError } from '../../managed-server/lifecycle/orcad-managed-pairing-repair-failure'

const LAUNCH_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const

export type ScheduleLaunchRetry = (
  record: WslHostDeploymentRecord,
  attempt: number,
  allowedFailedStatus?: WslHostStatus,
  allowDelayedFailed?: boolean,
  allowDeferredUpdate?: boolean
) => boolean

export function isRetryableDeferredLaunchError(error: unknown): boolean {
  return (
    error instanceof WslOrcadLaunchDeferredError && orcadLaunchBlockedCause(error)?.retry === true
  )
}

export function isPermanentLaunchError(error: unknown): boolean {
  return (
    error instanceof WslOrcadNotInstalledError ||
    (error instanceof WslOrcadLaunchDeferredError && !isRetryableDeferredLaunchError(error)) ||
    error instanceof WslOrcadConnectionSupersededError ||
    error instanceof OrcadHostUnsupportedError ||
    orcadLaunchBlockedCause(error)?.retry === false ||
    (error instanceof OrcadManagedIdentityError &&
      (error.sealed || error.wslHostKeyChanged || error.kind === 'replaced-server')) ||
    error instanceof OrcadManagedPairingRejectedError ||
    error instanceof OrcadManagedPairingRepairFailedError
  )
}

/** Bounded backoff retries for transient launch-connect failures while the distro keeps running. */
export function createLaunchRetryScheduler(params: {
  status: (environmentId: string) => WslHostStatus | undefined
  onStatusesChanged: (listener: () => void) => () => void
  onRetry: (
    record: WslHostDeploymentRecord,
    allowedFailedStatus: WslHostStatus | undefined,
    nextAttempt: number
  ) => Promise<void>
}): ScheduleLaunchRetry {
  const timers = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>
      allowedFailedStatus?: WslHostStatus
      allowDelayedFailed?: boolean
      allowDeferredUpdate?: boolean
    }
  >()
  let unsubscribe: (() => void) | null = null
  const clear = (environmentId: string): void => {
    const entry = timers.get(environmentId)
    if (!entry) {
      return
    }
    clearTimeout(entry.timer)
    timers.delete(environmentId)
    if (timers.size === 0) {
      unsubscribe?.()
      unsubscribe = null
    }
  }
  return (record, attempt, allowedFailedStatus, allowDelayedFailed, allowDeferredUpdate) => {
    const delay = LAUNCH_RETRY_DELAYS_MS[attempt]
    if (delay === undefined) {
      return false
    }
    const { environmentId } = record
    const keepDeferred = allowDeferredUpdate || Boolean(allowedFailedStatus?.deferredUpdate)
    clear(environmentId)
    unsubscribe ??= params.onStatusesChanged(() => {
      for (const [id, entry] of timers) {
        const current = params.status(id)
        if (
          entry.allowDelayedFailed &&
          current?.state === 'failed' &&
          (!current.deferredUpdate || entry.allowDeferredUpdate)
        ) {
          entry.allowedFailedStatus = current
          entry.allowDelayedFailed = false
          continue
        }
        if (
          current?.state === 'ready' ||
          current?.state === 'connecting' ||
          (current?.deferredUpdate &&
            !(entry.allowDeferredUpdate && current === entry.allowedFailedStatus)) ||
          (entry.allowedFailedStatus !== undefined && current !== entry.allowedFailedStatus)
        ) {
          clear(id)
        }
      }
    })
    const timer = setTimeout(() => {
      const allowed = timers.get(environmentId)?.allowedFailedStatus
      clear(environmentId)
      void params.onRetry(record, allowed, attempt + 1)
    }, delay)
    timer.unref?.()
    timers.set(environmentId, {
      timer,
      allowedFailedStatus,
      allowDelayedFailed,
      allowDeferredUpdate: keepDeferred
    })
    return true
  }
}

/** Distinguishes a confirmed removal from a temporarily unreadable deployment store. */
export async function readLaunchRecord(
  readRecords: () => Promise<WslHostDeploymentRecord[]>,
  environmentId: string
): Promise<
  | { status: 'found'; record: WslHostDeploymentRecord }
  | { status: 'missing' }
  | { status: 'unreadable' }
> {
  try {
    const found = (await readRecords()).find((entry) => entry.environmentId === environmentId)
    return found ? { status: 'found', record: found } : { status: 'missing' }
  } catch {
    return { status: 'unreadable' }
  }
}

export type DeferLaunchConnect = (
  record: WslHostDeploymentRecord,
  allowedFailedStatus?: WslHostStatus
) => void

/** Waits for a confirmed-running read; cancelled once the host reaches Ready any other way, or is removed. */
export function createLaunchDeferrals(params: {
  deps: Pick<WslHostServiceDependencies, 'deferUntilRunning'>
  records: () => Promise<WslHostDeploymentRecord[]>
  status: (environmentId: string) => WslHostStatus | undefined
  onStatusesChanged: (listener: () => void) => () => void
  onWake: (record: WslHostDeploymentRecord, allowedFailedStatus?: WslHostStatus) => Promise<void>
}): DeferLaunchConnect {
  const cancels = new Map<string, () => void>()
  let unsubscribe: (() => void) | null = null
  const settle = (environmentId: string): void => {
    cancels.get(environmentId)?.()
    cancels.delete(environmentId)
    if (cancels.size === 0) {
      unsubscribe?.()
      unsubscribe = null
    }
  }
  const defer: DeferLaunchConnect = (record, allowedFailedStatus) => {
    const { environmentId } = record
    unsubscribe ??= params.onStatusesChanged(() => {
      for (const id of cancels.keys()) {
        if (params.status(id)?.state === 'ready') {
          settle(id)
        }
      }
      if ([...cancels.keys()].some((id) => !params.status(id))) {
        void params
          .records()
          .then((records) => {
            for (const id of cancels.keys()) {
              if (!records.some((entry) => entry.environmentId === id)) {
                settle(id)
              }
            }
          })
          .catch(() => {})
      }
    })
    const deferUntilRunning = params.deps.deferUntilRunning ?? deferUntilWslDistroRunning
    const cancel = deferUntilRunning(record.distro, `wsl-host-launch:${environmentId}`, () => {
      settle(environmentId)
      return params.onWake(record, allowedFailedStatus)
    })
    cancels.set(environmentId, cancel ?? (() => {}))
  }
  return defer
}

export async function loadLaunchRecordOrRetry(
  readRecords: () => Promise<WslHostDeploymentRecord[]>,
  fallback: WslHostDeploymentRecord,
  attempt: number,
  allowedFailedStatus: WslHostStatus | undefined,
  scheduleRetry: ScheduleLaunchRetry,
  defer: (record: WslHostDeploymentRecord, allowedFailedStatus?: WslHostStatus) => void
): Promise<WslHostDeploymentRecord | null> {
  const result = await readLaunchRecord(readRecords, fallback.environmentId)
  if (result.status === 'found') {
    return result.record
  }
  if (result.status === 'unreadable' && !scheduleRetry(fallback, attempt, allowedFailedStatus)) {
    defer(fallback, allowedFailedStatus)
  }
  return null
}

/** The pairing still names this host as a WSL host: a key or SSH conflict hides the link. */
export async function pairedAsWslHost(
  deps: Pick<WslHostServiceDependencies, 'userDataPath'>,
  record: WslHostDeploymentRecord
): Promise<'paired' | 'unpaired' | 'unreadable'> {
  try {
    const environment = await resolveEnvironment(deps.userDataPath(), record.environmentId)
    return isWslHostRuntimeEnvironment(environment) &&
      sameWslDistro(environment.orcadDeployment.distro, record.distro)
      ? 'paired'
      : 'unpaired'
  } catch {
    return 'unreadable'
  }
}

/** A distro unregistered and re-imported under the same name is a new one: never deploy into it here. */
export async function sameDistroIdentity(
  deps: Pick<WslHostServiceDependencies, 'readDistroId'>,
  record: WslHostDeploymentRecord,
  fresh = false
): Promise<'match' | 'mismatch' | 'unreadable'> {
  if (!record.distroId) {
    return 'match'
  }
  const read =
    deps.readDistroId ??
    ((distro) => (fresh ? readWslDistroRegistryId(distro) : readWslDistroRegistryIdShared(distro)))
  const found = await read(record.distro).catch(() => null)
  return found === null ? 'unreadable' : found === record.distroId ? 'match' : 'mismatch'
}
