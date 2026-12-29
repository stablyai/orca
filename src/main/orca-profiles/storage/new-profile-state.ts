import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isWorkspaceBoardAvailable } from '../../../shared/settings/workspace-board-availability'
import { createInitialHomeWorkspaceState } from '../../persistence/loading-store/profile-loading/initial-home-workspace-state'
import {
  createInitialHomeProject,
  discardInitialHomeProject
} from '../../persistence/loading-store/profile-loading/initial-home-workspace'
import { LoadedCohortMigrationOperations } from '../../persistence/loading-store/profile-loading/loaded-cohort-migrations'
import { ProfileLoadFindings } from '../../persistence/loading-store/profile-loading/profile-load-findings'
import { acquireProfileStateRuntimeAdmission } from '../../persistence/profile-state/access/profile-state-access'
import { isSqliteAvailable } from '../../sqlite/sync-database'
import { migrateProfileStateToSqlite } from '../../persistence/profile-state/startup/profile-state-migration'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile,
  getProfileUserDataPath
} from '../profile-storage-paths'

type ProfileCreatorSettings = Pick<
  GlobalSettings,
  | 'workspaceBoardAvailable'
  | 'skillsPageAvailable'
  | 'experimentalNewAgentLoader'
  | 'experimentalUnifiedSidebar'
  | 'unifiedSidebarView'
> &
  Pick<PersistedState['ui'], 'groupBy'>

export async function initializeNewOrcaProfileState(
  profileId: string,
  telemetry: GlobalSettings['telemetry'],
  userDataPath = getProfileUserDataPath(),
  creator?: ProfileCreatorSettings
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
    const cohorts = new LoadedCohortMigrationOperations({ load: new ProfileLoadFindings() })
    // Inherited consent belongs to an install that already existed, so its milestone cohort is not fresh.
    const initial = cohorts.migrateCohortSeeds(
      telemetry
        ? cohorts.migrateTelemetry(
            {
              ...defaults,
              settings: {
                ...defaults.settings,
                telemetry: {
                  ...telemetry,
                  sidebarChoices: undefined,
                  protectedMilestones: { installCohort: 'existing' }
                }
              }
            },
            true
          )
        : cohorts.migrateTelemetry(defaults, false),
      false
    )
    const seeded = cohorts.seedDeleteOrcaChatsWithWorkspace(
      cohorts.seedWorktreeCardStyle(inheritCreatorViews(initial, creator), undefined),
      undefined
    )
    // The classic sidebar doesn't list threads without a project, so it opens in one.
    const home =
      seeded.settings.experimentalUnifiedSidebar === true
        ? undefined
        : await createInitialHomeProject()
    const grouped = creator ? { ...seeded, ui: { ...seeded.ui, groupBy: creator.groupBy } } : seeded
    const initialState = home ? createInitialHomeWorkspaceState(grouped, home) : grouped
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

/** Existing users keep their pages, sidebar and loader in each profile they create. */
function inheritCreatorViews<T extends { settings: GlobalSettings }>(
  state: T,
  creator: ProfileCreatorSettings | undefined
): T {
  if (!creator) {
    return state
  }
  return {
    ...state,
    settings: {
      ...state.settings,
      workspaceBoardAvailable: isWorkspaceBoardAvailable(creator),
      skillsPageAvailable: creator.skillsPageAvailable === true,
      experimentalNewAgentLoader: creator.experimentalNewAgentLoader,
      experimentalUnifiedSidebar: creator.experimentalUnifiedSidebar,
      unifiedSidebarView: creator.unifiedSidebarView
    }
  }
}
