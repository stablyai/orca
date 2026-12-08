import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { AsyncProfileStateAuthority, ProfileStateMaintenance } from './profile-state-authority'
import type { StoreDomains } from '../store-domain-composition'
import type { StoreRuntimeState } from '../store-runtime-state'
import { drainProfileStateOperations } from './profile-state-flush-lifetime'
import { enqueuePrimaryStateOperation, writeToDiskAsync } from './primary-state-writes'
import { flushCurrentStateAsync } from './write-flush-barriers'
import { scheduleFullProfileSave } from './write-scheduling'
import {
  persistGithubCache,
  suspendGithubCachePersistence
} from '../github-cache/github-cache-persistence'

export type ProfileStateMaintenanceOptions = {
  signal?: AbortSignal
  /** Recovery may need to preserve a database whose current state cannot be flushed. */
  flush?: boolean
}

export function enqueueProfileStateExport(
  runtime: StoreRuntimeState,
  domains: StoreDomains,
  exportState: (authority: AsyncProfileStateAuthority) => Promise<number | undefined>
): Promise<number | undefined> {
  if (runtime.writesFrozen || runtime.quitFlushStarted || runtime.profileMaintenancePending) {
    return Promise.reject(new Error('Cannot export finalized profile persistence'))
  }
  const authority = runtime.profileStateAuthority
  if (!authority?.asynchronous) {
    return Promise.resolve(undefined)
  }
  return enqueuePrimaryStateOperation(domains.writes, async () => {
    runtime.dirtyProfileStateDomains = null
    if (!(await writeToDiskAsync(domains.writes, { wholeSessions: true }))) {
      throw new Error('Profile state changed while preparing its export')
    }
    return exportState(authority)
  })
}

export function freezeProfileStateWrites(runtime: StoreRuntimeState): void {
  if (runtime.profileStateAuthority?.asynchronous) {
    throw new Error('Live profile persistence requires an awaited close')
  }
  runtime.writesFrozen = true
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  if (runtime.saveBaselineAuditTimer) {
    clearTimeout(runtime.saveBaselineAuditTimer)
    runtime.saveBaselineAuditTimer = null
  }
  suspendGithubCachePersistence(runtime)
  runtime.profileStateAuthority?.close?.()
}

export async function freezeProfileStateWritesAsync(runtime: StoreRuntimeState): Promise<void> {
  runtime.quitFlushStarted = true
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  if (runtime.saveBaselineAuditTimer) {
    clearTimeout(runtime.saveBaselineAuditTimer)
    runtime.saveBaselineAuditTimer = null
  }
  suspendGithubCachePersistence(runtime)
  try {
    await drainProfileStateOperations([
      runtime.pendingProfileMaintenance,
      runtime.activeViewPreference.flushAsync(),
      drainProfileFileWork(runtime)
    ])
  } finally {
    runtime.writesFrozen = true
    await runtime.profileStateAuthority?.close?.()
  }
}

/** Fence admission synchronously; only maintenance of unchanged state may resume. */
export function beginProfileStateMaintenance(
  runtime: StoreRuntimeState,
  domains: StoreDomains,
  options: ProfileStateMaintenanceOptions = {}
): Promise<ProfileStateMaintenance> {
  if (runtime.profileMaintenancePending || runtime.quitFlushStarted || runtime.writesFrozen) {
    return Promise.reject(new Error('Profile persistence is already stopped for maintenance'))
  }
  runtime.profileMaintenancePending = true
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  if (runtime.saveBaselineAuditTimer) {
    clearTimeout(runtime.saveBaselineAuditTimer)
    runtime.saveBaselineAuditTimer = null
  }
  suspendGithubCachePersistence(runtime)
  const resumePreference = runtime.activeViewPreference.pauseForMaintenance()
  const resumeScheduling = () => {
    runtime.writesFrozen = false
    runtime.profileMaintenancePending = false
    runtime.pendingProfileMaintenance = null
    resumePreference()
    scheduleFullProfileSave(domains.scheduling)
    // Updates admitted while paused (or a retry it skipped) resume their routine save.
    persistGithubCache(runtime, 'routine')
  }
  const paused = pauseProfileState(runtime, domains, options).then((authority) => {
    let consumed = false
    return {
      resume: async () => {
        if (consumed || runtime.quitFlushStarted || !runtime.profileMaintenancePending) {
          throw new Error('Profile persistence cannot resume after finalization')
        }
        consumed = true
        await authority.resume()
        if (runtime.quitFlushStarted) {
          await runtime.profileStateAuthority?.close?.()
          throw new Error('Profile persistence finalized during maintenance admission')
        }
        resumeScheduling()
      }
    }
  })
  const recoverable = paused.catch(async (error: unknown) => {
    if (await canResumeFailedMaintenance(runtime, options, error)) {
      resumeScheduling()
    } else {
      runtime.writesFrozen = true
      await runtime.profileStateAuthority?.close?.()
    }
    throw error
  })
  runtime.pendingProfileMaintenance = recoverable.then(() => {})
  void runtime.pendingProfileMaintenance.catch(() => {})
  return recoverable
}

async function canResumeFailedMaintenance(
  runtime: StoreRuntimeState,
  options: ProfileStateMaintenanceOptions,
  error: unknown
): Promise<boolean> {
  try {
    await drainProfileFileWork(runtime)
    if (
      options.flush === false ||
      runtime.writesFrozen ||
      profileStateWriterFailureOutcome(error) === 'indeterminate'
    ) {
      return false
    }
    const authority = runtime.profileStateAuthority
    if (authority?.asynchronous) {
      authority.assertWritable()
    }
    await (authority?.pauseForMaintenance
      ? (await authority.pauseForMaintenance()).resume()
      : authority?.assertCurrentRevision?.())
    return true
  } catch {
    return false
  }
}

async function pauseProfileState(
  runtime: StoreRuntimeState,
  domains: StoreDomains,
  { signal, flush = true }: ProfileStateMaintenanceOptions
): Promise<ProfileStateMaintenance> {
  const authority = runtime.profileStateAuthority
  signal?.throwIfAborted()
  await drainProfileFileWork(runtime)
  signal?.throwIfAborted()
  if (flush) {
    // Cancel between commands so dispatched commits retain known outcomes.
    await flushCurrentStateAsync(domains.flushBarriers, {
      requireInitialGenerationDurable: true,
      fullCheckpoint: true
    })
    signal?.throwIfAborted()
  }
  signal?.throwIfAborted()
  runtime.writesFrozen = true
  if (!flush) {
    await authority?.close?.()
    return {
      resume: async () => {
        throw new Error('Recovery maintenance requires reloading the profile')
      }
    }
  }
  if (authority?.pauseForMaintenance) {
    return authority.pauseForMaintenance()
  }
  await authority?.close?.()
  throw new Error('Profile authority cannot safely resume from maintenance')
}

async function drainProfileFileWork(runtime: StoreRuntimeState): Promise<void> {
  await drainProfileStateOperations([
    ...runtime.pendingProfileFlushes,
    runtime.staleProfileStateTempCleanup,
    runtime.pendingWrite,
    runtime.pendingSnapshotFileWork,
    runtime.staleGithubCacheTempCleanup,
    runtime.activeViewPreference.waitForPendingWrite(),
    runtime.profileStateAuthority?.drainBackups?.(
      runtime.profileMaintenancePending || runtime.quitFlushStarted
    )
  ])
}
