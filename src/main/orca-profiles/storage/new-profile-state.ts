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
  creator?: Pick<GlobalSettings, 'workspaceBoardAvailable' | 'skillsPageAvailable'>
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
    const inheritedTelemetry = telemetry
      ? (({ mobileOutcomes: _dropped, ...rest }) => ({
          ...rest,
          protectedMilestones: { installCohort: 'existing' as const }
        }))(telemetry)
      : undefined
    // Inherited consent belongs to an install that already existed, so its milestone cohort is not fresh.
    const initial = cohorts.migrateCohortSeeds(
      inheritedTelemetry
        ? cohorts.migrateTelemetry(
            {
              ...defaults,
              settings: { ...defaults.settings, telemetry: inheritedTelemetry }
            },
            true
          )
        : cohorts.migrateTelemetry(defaults, false),
      false
    )
    const seeded = cohorts.seedDeleteOrcaChatsWithWorkspace(
      cohorts.seedWorktreeCardStyle(inheritPageAvailability(initial, creator), undefined),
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

/** Existing users keep their pages in each profile they create. */
function inheritPageAvailability<T extends { settings: GlobalSettings }>(
  state: T,
  creator: Pick<GlobalSettings, 'workspaceBoardAvailable' | 'skillsPageAvailable'> | undefined
): T {
  if (!creator) {
    return state
  }
  return {
    ...state,
    settings: {
      ...state.settings,
      workspaceBoardAvailable: isWorkspaceBoardAvailable(creator),
      skillsPageAvailable: creator.skillsPageAvailable === true
    }
  }
}
