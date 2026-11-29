import { randomInt } from 'node:crypto'
import {
  parseOnboardingAgentSurfaceCohort,
  type OnboardingAgentSurfaceCohort
} from '../../../../shared/telemetry/telemetry-settings-types'
import { getMainE2EConfig } from '../../../startup/testing/e2e-config'
import type { AutomationStorageAuthority } from '../../scheduling-automations/automation-owner-projection'
import '../database/profile-state-database'
import { isSqliteAvailable as isProfileStateSqliteAvailable } from '../../../sqlite/sync-database'
import type {
  ProfileStateStoreFactoryOptions,
  ProfileStateStoreFactoryResult
} from './profile-state-store-factory'
import { createLiveProfileStateStore } from './profile-state-live-store-factory'

export type ProfileStateStartupRuntime = 'desktop' | 'orcad'

export type ProfileStateStartupAuthorityOptions = Omit<
  ProfileStateStoreFactoryOptions,
  'storageAuthority'
> & {
  runtime: ProfileStateStartupRuntime
  enrollOnboardingAgentSurface?: boolean
  storageAuthority: AutomationStorageAuthority
  onPersistenceFailure?: (error: Error) => void
  onPersistenceSaveDelayChanged?: (delayed: boolean) => void
  /** See ProfileStateWorkerAuthorityOptions.writerIdleStopMs. */
  writerIdleStopMs?: number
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
  if (options.runtime === 'orcad' && !isProfileStateSqliteAvailable()) {
    throw new ProfileStateStartupAuthorityError()
  }
  const shouldEnroll =
    options.runtime === 'desktop' &&
    options.storageAuthority === 'desktop' &&
    options.enrollOnboardingAgentSurface === true
  return createLiveProfileStateStore(
    {
      ...options,
      assignOnboardingAgentSurfaceCohort: shouldEnroll
        ? assignOnboardingAgentSurfaceCohort
        : undefined
    },
    {
      onSaveDelayChanged: options.onPersistenceSaveDelayChanged,
      writerIdleStopMs: options.writerIdleStopMs,
      onFailure:
        options.onPersistenceFailure ??
        ((error) =>
          console.error('[persistence] Saving has stopped. Restart Orca before continuing.', error))
    }
  )
}

function assignOnboardingAgentSurfaceCohort(): OnboardingAgentSurfaceCohort {
  const forced = getMainE2EConfig().enabled
    ? parseOnboardingAgentSurfaceCohort(process.env.ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM)
    : undefined
  return forced ?? (randomInt(2) === 0 ? 'control' : 'treatment')
}
