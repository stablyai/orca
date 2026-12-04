import type { OnboardingAgentSurfaceCohort } from '../../../../shared/telemetry/telemetry-settings-types'
import { Store } from '../../loading-store/store'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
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

// Startup waits on this copy; a stalled disk must fall back to skipping the repairs, not hang the boot.
const STARTUP_BACKUP_TIMEOUT_MS = 30_000

/** Publish state only after a worker owns its exact bootstrap revision. */
export async function createLiveProfileStateStore(
  options: ProfileStateStoreFactoryOptions & {
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  },
  workerOptions: ProfileStateWorkerAuthorityOptions = {}
): Promise<ProfileStateStoreFactoryResult> {
  const { initialState: initial, ...prepared } = prepareProfileStateStore(options)

  // Consume before retirement to preserve the bootstrap revision fence.
  const parsed = initial.takeParsedState?.()
  const serializedState = initial.serializedState
  const authority = new ProfileStateWorkerAuthority(
    initial.authority.retireForWorker(),
    workerOptions
  )
  try {
    await authority.ready
    // COMPAT(layout-owner): profile copy before the layout repairs at load; remove one release after the window-owned path is deleted.
    const skipLayoutOwnerLoadRepairs =
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      (await ensureProfileStatePreMigrationBackup(options.databaseFile, options.profileId, (job) =>
        runProfileStateBackupWorker(job, {
          workerPath: workerOptions.backupWorkerPath,
          timeoutMs: STARTUP_BACKUP_TIMEOUT_MS
        })
      )) === 'failed'
    if (skipLayoutOwnerLoadRepairs) {
      console.error('[persistence] Skipping layout repairs at load until the profile copy succeeds')
    }
    const initialAuthorityState = initial.takeParsedState
      ? { authority, takeParsedState: () => parsed }
      : { authority, serializedState }
    return {
      ...prepared,
      store: new Store({
        dataFile: options.dataFile,
        storageAuthority: options.storageAuthority,
        initializeHomeWorkspace: options.initializeHomeWorkspace,
        assignOnboardingAgentSurfaceCohort:
          prepared.classification === 'neither'
            ? options.assignOnboardingAgentSurfaceCohort
            : undefined,
        profileStateAuthority: authority,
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
    throw error
  }
}
