import { isMissingWorkerBundleError } from '../../profile-state/writer/profile-state-writer-errors'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  beginProfileStateMaintenance,
  freezeProfileStateWrites,
  freezeProfileStateWritesAsync,
  type ProfileStateMaintenanceOptions
} from './profile-state-maintenance'
import type { ProfileStateMaintenance } from './profile-state-authority'
import { retireWorkerAuthorityForMissingBundle } from './primary-state-write-runtime'
import type { PrimaryStateWriteOperations } from './primary-state-writes'
import type { StateSerializationSecretHandlingOperations } from './state-serialization-secret-handling'
import type { WriteFlushBarrierOperations } from './write-flush-barriers'
import type { WriteSchedulingOperations } from './write-scheduling'

export type PreparedProfileStateExport = {
  readonly json: string
  commit(): void
}

/** Hands the profile's storage over: to an export, to maintenance, or to whoever opens it next. */
export class ProfileStorage {
  constructor(
    private readonly runtime: StoreRuntimeState,
    private readonly serialization: StateSerializationSecretHandlingOperations,
    private readonly writes: PrimaryStateWriteOperations,
    private readonly scheduling: WriteSchedulingOperations,
    private readonly flushBarriers: WriteFlushBarrierOperations
  ) {}

  /** Accept secret retention only after the export commits, preserving sealed fallback on failed migration. */
  prepareExport(): PreparedProfileStateExport {
    const built = this.serialization.buildStateToSave()
    let committed = false
    return {
      json: built.payload.toString('utf8'),
      commit: () => {
        if (committed) {
          return
        }
        this.runtime.protectedSecrets.commitRetentionUpdates(built.protectedSecretUpdates)
        committed = true
      }
    }
  }

  verifyPersistedRevision(): Promise<void> {
    return this.writes.enqueueOperation(async () => {
      const authority = this.runtime.profileStateAuthority
      if (!authority?.assertCurrentRevision || this.runtime.admission.writesFrozen) {
        throw new Error('Profile revision unavailable')
      }
      try {
        await authority.assertCurrentRevision()
      } catch (error) {
        if (
          authority.asynchronous &&
          isMissingWorkerBundleError(error) &&
          (await retireWorkerAuthorityForMissingBundle(this.runtime, authority))
        ) {
          // initializeFromRevision() already verified the on-disk revision during retirement.
          return
        }
        throw error
      }
    })
  }

  freezeWrites(): void {
    freezeProfileStateWrites(this.runtime)
  }

  freezeWritesAsync(): Promise<void> {
    return freezeProfileStateWritesAsync(this.runtime)
  }

  beginMaintenance(options?: ProfileStateMaintenanceOptions): Promise<ProfileStateMaintenance> {
    return beginProfileStateMaintenance(
      this.runtime,
      { scheduling: this.scheduling, flushBarriers: this.flushBarriers },
      options
    )
  }
}
