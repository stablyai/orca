import { randomInt } from 'node:crypto'
import {
  parseOnboardingAgentSurfaceCohort,
  type OnboardingAgentSurfaceCohort
} from '../../../../shared/telemetry/telemetry-settings-types'
import { isDesktopCoreOwnerBackend } from '../../../../shared/backend/desktop-core-owner-switch'
import { getMainE2EConfig } from '../../../startup/testing/e2e-config'
import type { AutomationStorageAuthority } from '../../scheduling-automations/automation-owner-projection'
import '../database/profile-state-database'
import { isSqliteAvailable as isProfileStateSqliteAvailable } from '../../../sqlite/sync-database'
import type {
  ProfileStateStoreFactoryOptions,
  ProfileStateStoreFactoryResult
} from './profile-state-store-factory'
import { createLiveProfileStateStore } from './profile-state-live-store-factory'

// Extend the grace period across repeated short reopens.
export const DESKTOP_PROFILE_WRITER_IDLE_STOP_MS = 20_000
export const DESKTOP_PROFILE_WRITER_IDLE_STOP_MAX_MS = 120_000

export type ProfileStateStartupRuntime = 'desktop' | 'orcad'

export type ProfileStateStartupAuthorityOptions = Omit<
  ProfileStateStoreFactoryOptions,
  'storageAuthority'
> & {
  runtime: ProfileStateStartupRuntime
  desktopProfile?: boolean
  /** See StoreRuntimeOptions.leaveUsageSharingUnset. */
  leaveUsageSharingUnset?: boolean
  /** See StoreRuntimeOptions.serverProfile. */
  serverProfile?: boolean
  onboardingAgentSurfaceLaunch?: 'interactive' | 'background'
  storageAuthority: AutomationStorageAuthority
  onPersistenceFailure?: (error: Error) => void
  onPersistenceSaveDelayChanged?: (delayed: boolean) => void
  /** See ProfileStateWorkerAuthorityOptions.writerIdleStopMs. */
  writerIdleStopMs?: number
  /** See ProfileStateWorkerAuthorityOptions.writerIdleStopMaxMs. */
  writerIdleStopMaxMs?: number
}

export class ProfileStateStartupAuthorityError extends Error {
  readonly code = 'orcad-sqlite-authority-unsupported' as const

  constructor() {
    super(
      'orcad requires SQLite database and backup support. Launch it through its pinned Node runtime.'
    )
    this.name = 'ProfileStateStartupAuthorityError'
  }
}

/** Desktop and orcad share the validated authority boundary. */
export async function createProfileStateStoreForStartup(
  options: ProfileStateStartupAuthorityOptions
): Promise<ProfileStateStoreFactoryResult> {
  if (
    options.runtime === 'desktop' &&
    options.storageAuthority === 'desktop' &&
    isDesktopCoreOwnerBackend()
  ) {
    throw new Error(
      'Desktop main must not open the profile Store when ORCA_DESKTOP_CORE_OWNER=backend'
    )
  }
  if (options.runtime === 'orcad' && !isProfileStateSqliteAvailable()) {
    throw new ProfileStateStartupAuthorityError()
  }
  // Serve mode uses runtime storage authority even when the Electron desktop binary hosts it.
  const assignOnboardingAgentSurfaceCohort =
    options.runtime === 'desktop' && options.storageAuthority === 'desktop'
      ? getOnboardingAgentSurfaceAssignment(options.onboardingAgentSurfaceLaunch)
      : undefined
  const desktopProfile = options.runtime === 'desktop' || options.desktopProfile
  const result = await createLiveProfileStateStore(
    {
      ...options,
      assignOnboardingAgentSurfaceCohort
    },
    {
      onSaveDelayChanged: options.onPersistenceSaveDelayChanged,
      writerIdleStopMs:
        options.writerIdleStopMs ??
        (desktopProfile ? DESKTOP_PROFILE_WRITER_IDLE_STOP_MS : undefined),
      writerIdleStopMaxMs:
        options.writerIdleStopMaxMs ??
        (desktopProfile && options.writerIdleStopMs === undefined
          ? DESKTOP_PROFILE_WRITER_IDLE_STOP_MAX_MS
          : undefined),
      onFailure:
        options.onPersistenceFailure ??
        ((error) =>
          console.error('[persistence] Saving has stopped. Restart Orca before continuing.', error))
    }
  )
  // Before any window or client hydrates sessions, or a fresh tab under `C:/` strands the old ones
  // (#57602). Only the authoritative desktop store writes, and a failure never blocks launch.
  if (process.platform === 'win32') {
    await import('../../../workspaces/catalog/windows-separator-startup')
      .then(({ rekeyWindowsSeparatorWorktreesForStartup }) =>
        rekeyWindowsSeparatorWorktreesForStartup(result.store, options)
      )
      .catch((error: unknown) => console.error('[worktrees] startup re-key failed:', error))
  }
  if (options.userDataPath !== undefined) {
    const { userDataPath, profileId } = options
    await import('../../../settings-file/settings-file-startup')
      .then(({ startSettingsFile }) => startSettingsFile(result.store, userDataPath, profileId))
      .catch((error: unknown) => console.error('[settings-file] startup failed:', error))
  }
  return result
}

function getOnboardingAgentSurfaceAssignment(
  launch: ProfileStateStartupAuthorityOptions['onboardingAgentSurfaceLaunch']
): (() => OnboardingAgentSurfaceCohort) | undefined {
  if (!launch) {
    return undefined
  }
  const forced = getMainE2EConfig().enabled
    ? parseOnboardingAgentSurfaceCohort(process.env.ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM)
    : undefined
  if (forced) {
    return () => forced
  }
  return launch === 'interactive' ? () => (randomInt(2) === 0 ? 'control' : 'treatment') : undefined
}
