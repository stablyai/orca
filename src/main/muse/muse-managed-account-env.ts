// Resolves isolated XDG/auth environment overrides for Orca-managed Muse accounts.

import { resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { profileOfDataHome } from '../managed-data-accounts/profile-sign-in-marks'
import {
  getManagedDataAccountService,
  type ManagedDataAccountService
} from '../managed-data-accounts/service'

export function activeMuseManagedAccountEnv(
  service?: Pick<ManagedDataAccountService, 'launchEnvironment'>
): Record<string, string> {
  if (!service && !hasAppEnvironment()) {
    return {}
  }
  // Propagate errors on a broken selected profile instead of silently falling back to System auth.
  return (service ?? getManagedDataAccountService()).launchEnvironment('muse')
}

export function museManagedAccountEnvForDataDir(
  accountDir: string,
  options?: {
    root?: string
    service?: Pick<ManagedDataAccountService, 'environmentForAccount'>
  }
): Record<string, string> {
  if (!options?.service && !hasAppEnvironment()) {
    return {}
  }
  const root =
    options?.root ?? resolve(getAppEnvironment().getPath('userData'), 'managed-data-accounts')
  const profileId = profileOfDataHome('muse', accountDir, root)
  if (!profileId) {
    return {}
  }
  // Validate only this profile so an unrelated broken profile cannot block it, and never fail open.
  return (options?.service ?? getManagedDataAccountService()).environmentForAccount(
    'muse',
    profileId
  )
}

export function managedMuseAccountDataDirs(): string[] {
  if (!hasAppEnvironment()) {
    return []
  }
  try {
    const service = getManagedDataAccountService()
    const state = service.list('muse')
    const dirs: string[] = []
    for (const account of state.accounts) {
      try {
        dirs.push(service.environmentForAccount('muse', account.id, state).XDG_DATA_HOME)
      } catch {
        // Skip broken inactive profiles when enumerating transcript fallback candidates.
      }
    }
    return dirs
  } catch {
    return []
  }
}
