import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { ProfileStateMaintenance } from './profile-state-authority'
import type { WriteFlushBarrierOperations } from './write-flush-barriers'
import type { WriteSchedulingOperations } from './write-scheduling'
import type { StoreRuntimeState } from '../store-runtime-state'
import { drainProfileStateOperations } from './pending-profile-work'

export type ProfileStateMaintenanceOptions = {
  signal?: AbortSignal
  /** Recovery may need to preserve a database whose current state cannot be flushed. */
  flush?: boolean
}

type SavingParts = {
  readonly scheduling: WriteSchedulingOperations
  readonly flushBarriers: WriteFlushBarrierOperations
}

export function freezeProfileStateWrites(runtime: StoreRuntimeState): void {
  if (runtime.profileStateAuthority?.asynchronous) {
    throw new Error('Live profile persistence requires an awaited close')
  }
  runtime.admission.freeze()
  runtime.saveTimer.stop()
  runtime.githubCache.suspend()
  runtime.profileStateAuthority?.close?.()
}

export async function freezeProfileStateWritesAsync(runtime: StoreRuntimeState): Promise<void> {
  runtime.admission.startQuitFlush()
  runtime.saveTimer.stop()
  runtime.githubCache.suspend()
  try {
    await drainProfileStateOperations([
      runtime.admission.pendingMaintenance,
      runtime.activeViewPreference.flushAsync(),
      drainProfileFileWork(runtime)
    ])
  } finally {
    await runtime.githubCache.freezeAndDrain()
    await runtime.profileStateAuthority?.close?.()
  }
}

/** Fence admission synchronously; only maintenance of unchanged state may resume. */
export function beginProfileStateMaintenance(
  runtime: StoreRuntimeState,
  parts: SavingParts,
  options: ProfileStateMaintenanceOptions = {}
): Promise<ProfileStateMaintenance> {
  const { admission } = runtime
  if (admission.isClosed) {
    return Promise.reject(new Error('Profile persistence is already stopped for maintenance'))
  }
  admission.startMaintenance()
  runtime.saveTimer.stop()
  runtime.githubCache.suspend()
  const resumePreference = runtime.activeViewPreference.pauseForMaintenance()
  const resumeScheduling = () => {
    admission.endMaintenance()
    resumePreference()
    parts.scheduling.scheduleFullSave()
    // Updates admitted while paused (or a retry it skipped) resume their routine save.
    runtime.githubCache.save()
  }
  // Maintenance may move the profile: the off-main cache save's connection closes first.
  const paused = runtime.githubCache
    .drain()
    .then(() => pauseProfileState(runtime, parts, options))
    .then((authority) => {
      let consumed = false
      return {
        resume: async () => {
          if (consumed || admission.quitFlushStarted || !admission.maintenancePending) {
            throw new Error('Profile persistence cannot resume after finalization')
          }
          consumed = true
          await authority.resume()
          if (admission.quitFlushStarted) {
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
      await runtime.githubCache.freezeAndDrain()
      await runtime.profileStateAuthority?.close?.()
    }
    throw error
  })
  const pending = recoverable.then(() => {})
  admission.trackMaintenance(pending)
  void pending.catch(() => {})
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
      runtime.admission.writesFrozen ||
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
  parts: SavingParts,
  { signal, flush = true }: ProfileStateMaintenanceOptions
): Promise<ProfileStateMaintenance> {
  signal?.throwIfAborted()
  await drainProfileFileWork(runtime)
  signal?.throwIfAborted()
  if (flush) {
    // Cancel between commands so dispatched commits retain known outcomes.
    await parts.flushBarriers.flushCurrentState({
      requireInitialGenerationDurable: true,
      fullCheckpoint: true
    })
    signal?.throwIfAborted()
  }
  signal?.throwIfAborted()
  // Callers move the profile once this resolves: no cache save may still hold its file.
  await runtime.githubCache.freezeAndDrain()
  const authority = runtime.profileStateAuthority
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
    ...runtime.pendingWork.flushes,
    runtime.staleProfileStateTempCleanup,
    runtime.pendingWork.write,
    runtime.pendingWork.snapshotFileWork,
    runtime.staleGithubCacheTempCleanup,
    runtime.activeViewPreference.waitForPendingWrite(),
    runtime.profileStateAuthority?.drainBackups?.(runtime.admission.isFinalizing)
  ])
}
