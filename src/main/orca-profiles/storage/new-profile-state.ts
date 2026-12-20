import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isWorkspaceBoardAvailable } from '../../../shared/settings/workspace-board-availability'
import { createInitialHomeWorkspaceState } from '../../persistence/loading-store/profile-loading/initial-home-workspace-state'
import {
  createInitialHomeProject,
  discardInitialHomeProject
} from '../../persistence/loading-store/profile-loading/initial-home-workspace'
import { LoadedCohortMigrationOperations } from '../../persistence/loading-store/profile-loading/loaded-cohort-migrations'
import { acquireProfileStateRuntimeAdmission } from '../../persistence/profile-state/access/profile-state-access'
import '../../persistence/profile-state/database/profile-state-database'
import { isSqliteAvailable } from '../../sqlite/sync-database'
import { migrateProfileStateToSqlite } from '../../persistence/profile-state/startup/profile-state-migration'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile,
  getProfileUserDataPath
} from '../profile-storage-paths'

export async function initializeNewOrcaProfileState(
  profileId: string,
  telemetry: GlobalSettings['telemetry'],
  userDataPath = getProfileUserDataPath(),
  creator?: Pick<GlobalSettings, 'workspaceBoardAvailable'>
): Promise<void> {
  if (!isSqliteAvailable()) {
    throw new Error('Creating profile state requires the bundled Orca runtime.')
  }
  const admission = acquireProfileStateRuntimeAdmission(userDataPath)
  try {
    const dataFile = getOrcaProfileDataFile(profileId, userDataPath)
    const databaseFile = getOrcaProfileStateDatabaseFile(profileId, userDataPath)
    if (existsSync(dataFile) || existsSync(databaseFile)) {
      return
    }
    const defaults = getDefaultPersistedState(homedir())
    const cohorts = new LoadedCohortMigrationOperations({ loadNeedsSave: false })
    // Inherited consent belongs to an install that already existed, so its milestone cohort is not fresh.
    const initial = cohorts.migrateCohortSeeds(
      telemetry
        ? cohorts.migrateTelemetry(
            {
              ...defaults,
              settings: {
                ...defaults.settings,
                telemetry: { ...telemetry, protectedMilestones: { installCohort: 'existing' } }
              }
            },
            true
          )
        : cohorts.migrateTelemetry(defaults, false),
      false
    )
    const seeded = cohorts.seedDeleteOrcaChatsWithWorkspace(
      cohorts.seedWorktreeCardStyle(inheritWorkspaceBoard(initial, creator), undefined),
      undefined
    )
    const home = await createInitialHomeProject()
    const initialState = home ? createInitialHomeWorkspaceState(seeded, home) : seeded
    let migrated: ReturnType<typeof migrateProfileStateToSqlite>
    try {
      migrated = migrateProfileStateToSqlite({
        dataFile,
        databaseFile,
        profileId,
        expectedLegacyJson: undefined,
        serializedState: JSON.stringify({
          ...initialState,
          chatUiLaunchTipAudience: cohorts.captureChatUiLaunchTipAudience(undefined)
        })
      })
    } catch (error) {
      // A failure after publication leaves a saved profile that still opens this folder.
      if (home && (await isMissing(databaseFile))) {
        await discardInitialHomeProject(home)
      }
      throw error
    }
    migrated.authority.close()
  } finally {
    admission.release()
  }
}

function isMissing(path: string): Promise<boolean> {
  return access(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  )
}

/** A person who already has the Workspace board keeps it in each profile they create. */
function inheritWorkspaceBoard<T extends { settings: GlobalSettings }>(
  state: T,
  creator: Pick<GlobalSettings, 'workspaceBoardAvailable'> | undefined
): T {
  if (creator === undefined || !isWorkspaceBoardAvailable(creator)) {
    return state
  }
  return { ...state, settings: { ...state.settings, workspaceBoardAvailable: true } }
}
