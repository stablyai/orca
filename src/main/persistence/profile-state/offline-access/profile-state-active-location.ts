import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../../../../shared/orca-profiles/profile-state-storage-paths'
import type { ProfileStateOfflineLocation } from './profile-state-offline-settings'
import { ProfileStateRecoveryCommandError } from '../../../../shared/orca-profiles/profile-state-recovery-command'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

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
      if (!isPlainRecord(parsed) || !Array.isArray(parsed.profiles)) {
        continue
      }
      const profileId = selectedProfileId ?? parsed.activeProfileId
      if (
        typeof profileId === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(profileId) &&
        parsed.profiles.some((profile) => isPlainRecord(profile) && profile.id === profileId)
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
