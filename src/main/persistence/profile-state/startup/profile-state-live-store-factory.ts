import type { OnboardingAgentSurfaceCohort } from '../../../../shared/telemetry/telemetry-settings-types'
import { ProtectedSecretPersistence } from '../../../credentials/protected-secret-persistence'
import { hydrateProfileSecretsForLoad } from '../../loading-store/profile-loading/hydrate-profile-secrets'
import { createInitialHomeProject } from '../../loading-store/profile-loading/initial-home-workspace'
import { Store } from '../../loading-store/store'
import { ensureProfileStatePreMigrationBackup } from '../backup/profile-state-pre-migration-backup'
import { runProfileStateBackupWorker } from '../backup/profile-state-backup-worker'
import {
  prepareProfileStateStore,
  type ProfileStateStoreFactoryOptions,
  type ProfileStateStoreFactoryResult
} from './profile-state-store-factory'
import {
  ProfileStateWorkerAuthority,
  type ProfileStateWorkerAuthorityOptions
} from '../profile-state-worker-authority'
import {
  openProfileStateDatabaseReadOnly,
  ProfileStateWalSharedMemoryError
} from '../database/profile-state-database'
import {
  isNonCorruptProfileStateOpenError,
  ProfileStateDatabaseOpenError
} from '../database/profile-state-database-errors'
import { ProfileStateRecoveryRequiredError } from '../recovery/profile-state-recovery-required'
import { ProfileStateWriterError } from '../writer/profile-state-writer-errors'
import { isSqliteReadOnly } from '../../../sqlite/sqlite-read-failure'

// Startup waits on this copy; a stalled disk must fall back to skipping the repairs, not hang the boot.
const STARTUP_BACKUP_TIMEOUT_MS = 30_000

/** Hand off the admitted revision, including when the first write opens the worker. */
export async function createLiveProfileStateStore(
  options: ProfileStateStoreFactoryOptions & {
    initializeHomeWorkspace?: boolean
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
    leaveUsageSharingUnset?: boolean
  },
  workerOptions: ProfileStateWorkerAuthorityOptions = {}
): Promise<ProfileStateStoreFactoryResult> {
  const { initialState: initial, ...prepared } = prepareProfileStateStore(options, {
    verifyBootstrapReadIntegrity: false
  })

  // Consume before retirement to preserve the bootstrap revision fence.
  const parsed = initial.takeParsedState?.()
  const serializedState = initial.serializedState
  let admitted = false
  // Before admission, the startup recovery path owns error reporting.
  const authority = new ProfileStateWorkerAuthority(initial.authority.retireForWorker(), {
    ...workerOptions,
    onFailure: (error) => {
      if (admitted) {
        workerOptions.onFailure?.(error)
      }
    },
    onSaveDelayChanged: (delayed) => {
      if (admitted) {
        workerOptions.onSaveDelayChanged?.(delayed)
      }
    }
  })
  try {
    // Newly created and migrated databases were just validated. Existing files still need
    // the worker's off-main integrity check, schema upgrades and writable revision fence.
    if (prepared.classification === 'sqlite-only' || prepared.classification === 'both') {
      await authority.assertCurrentRevision()
    }
    admitted = true
    // COMPAT(profile-pre-migration-backup): profile copy before the layout repairs at load; remove one release after the window-owned path is deleted.
    const skipLayoutOwnerLoadRepairs =
      (await ensureProfileStatePreMigrationBackup(options.databaseFile, options.profileId, (job) =>
        runProfileStateBackupWorker(job, {
          workerPath: workerOptions.backupWorkerPath,
          timeoutMs: STARTUP_BACKUP_TIMEOUT_MS
        })
      )) === 'failed'
    if (skipLayoutOwnerLoadRepairs) {
      console.error('[persistence] Skipping layout repairs at load until the profile copy succeeds')
    }
    const protectedSecrets = new ProtectedSecretPersistence()
    const hydratedParsed = await hydrateProfileSecretsForLoad(
      protectedSecrets,
      parsed,
      serializedState
    )
    const initialAuthorityState =
      initial.takeParsedState || hydratedParsed !== undefined
        ? { authority, takeParsedState: () => hydratedParsed }
        : { authority, serializedState }
    return {
      ...prepared,
      store: new Store({
        dataFile: options.dataFile,
        storageAuthority: options.storageAuthority,
        initialHomeProject:
          options.initializeHomeWorkspace && parsed === undefined && serializedState === undefined
            ? await createInitialHomeProject(`${options.databaseFile}.initial-home`)
            : undefined,
        // The loader enrolls only a profile with no stored document, minting its identity on this
        // launch; a first boot that published its empty database but never committed counts.
        assignOnboardingAgentSurfaceCohort: options.assignOnboardingAgentSurfaceCohort,
        leaveUsageSharingUnset: options.leaveUsageSharingUnset,
        profileStateAuthority: authority,
        protectedSecrets,
        skipLayoutOwnerLoadRepairs,
        initialAuthorityState: {
          ...initialAuthorityState,
          unboundPaneAliases: initial.unboundPaneAliases
        }
      })
    }
  } catch (error) {
    try {
      await authority.close()
    } catch (closeError) {
      console.error('[persistence] Failed to close a refused profile writer:', closeError)
    }
    if (!admitted) {
      if (error instanceof ProfileStateDatabaseOpenError && error.code === 'wal-shm-unsupported') {
        // The writer sends only the code, message and SQLite cause. We already know its path.
        throw new ProfileStateWalSharedMemoryError(options.databaseFile, error.cause)
      }
      if (
        error instanceof ProfileStateDatabaseOpenError &&
        !isNonCorruptProfileStateOpenError(error) &&
        !hasSqliteReadOnlyCause(error)
      ) {
        throw new ProfileStateRecoveryRequiredError(options, error)
      }
      if (error instanceof ProfileStateWriterError) {
        try {
          openProfileStateDatabaseReadOnly(options.databaseFile, options.profileId).db.close()
        } catch (openError) {
          if (
            openError instanceof ProfileStateDatabaseOpenError &&
            !isNonCorruptProfileStateOpenError(openError)
          ) {
            throw new ProfileStateRecoveryRequiredError(options, openError)
          }
          if (
            openError instanceof ProfileStateDatabaseOpenError &&
            openError.code === 'wal-shm-unsupported'
          ) {
            throw openError
          }
        }
      }
    }
    throw error
  }
}

function hasSqliteReadOnlyCause(error: unknown): boolean {
  const seen = new Set<object>()
  let current: unknown = error
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    if (isSqliteReadOnly(current)) {
      return true
    }
    current = 'cause' in current ? current.cause : undefined
  }
  return false
}
