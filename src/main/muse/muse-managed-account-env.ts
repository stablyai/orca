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
    return getManagedDataAccountService()
      .transcriptEnvironments('muse')
      .map((env) => env.XDG_DATA_HOME)
  } catch {
    return []
  }
}

export function managedMuseAccountConfigHomes(): string[] {
  return readManagedMuseAccountConfigHomes().configHomes
}

export function readManagedMuseAccountConfigHomes(): {
  configHomes: string[]
  incomplete: boolean
} {
  if (!hasAppEnvironment()) {
    return { configHomes: [], incomplete: false }
  }
  try {
    const service = getManagedDataAccountService()
    const total = service.list('muse').accounts.length
    const configHomes = service
      .transcriptEnvironments('muse')
      .flatMap((env) => (env.XDG_CONFIG_HOME ? [env.XDG_CONFIG_HOME] : []))
    return { configHomes, incomplete: configHomes.length < total }
  } catch {
    return { configHomes: [], incomplete: true }
  }
}
