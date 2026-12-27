// Resolves isolated XDG/auth environment overrides for Orca-managed Muse accounts.

import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { getManagedDataAccountService } from '../managed-data-accounts/service'

export function activeMuseManagedAccountEnv(): Record<string, string> {
  if (!hasAppEnvironment()) {
    return {}
  }
  try {
    return getManagedDataAccountService().launchEnvironment('muse')
  } catch {
    return {}
  }
}

export function museManagedAccountEnvForDataDir(accountDir: string): Record<string, string> {
  if (!hasAppEnvironment()) {
    return {}
  }
  try {
    const target = normalizeRuntimePathForComparison(accountDir)
    const match = getManagedDataAccountService()
      .transcriptEnvironments('muse')
      .find((env) => normalizeRuntimePathForComparison(env.XDG_DATA_HOME) === target)
    return match ?? {}
  } catch {
    return {}
  }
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
