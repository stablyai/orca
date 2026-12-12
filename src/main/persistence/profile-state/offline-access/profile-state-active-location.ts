import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../../../../shared/orca-profiles/profile-state-storage-paths'
import type { ProfileStateOfflineLocation } from './profile-state-offline-settings'
import { ProfileStateRecoveryCommandError } from '../../../../shared/orca-profiles/profile-state-recovery-command'

export function getActiveProfileStateLocation(
  userDataPath: string,
  selectedProfileId?: string
): ProfileStateOfflineLocation | undefined {
  const indexPath = join(userDataPath, 'orca-profile-index.json')
  let foundIndex = false
  for (const candidate of [indexPath, `${indexPath}.bak`]) {
    if (!existsSync(candidate)) {
      continue
    }
    foundIndex = true
    try {
      const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf-8'))
      if (!isRecord(parsed) || !Array.isArray(parsed.profiles)) {
        continue
      }
      const profileId = selectedProfileId ?? parsed.activeProfileId
      if (
        typeof profileId === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(profileId) &&
        parsed.profiles.some((profile) => isRecord(profile) && profile.id === profileId)
      ) {
        return {
          dataFile: getOrcaProfileDataFile(profileId, userDataPath),
          databaseFile: getOrcaProfileStateDatabaseFile(profileId, userDataPath),
          profileId
        }
      }
    } catch {
      // Try the index backup before failing closed.
    }
  }
  if (!foundIndex) {
    return undefined
  }
  throw new ProfileStateRecoveryCommandError(
    'runtime_error',
    `Could not resolve ${selectedProfileId ?? 'active'} profile from index ${indexPath}`
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
