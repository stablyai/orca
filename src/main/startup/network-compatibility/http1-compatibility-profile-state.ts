import { existsSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  parseProfileStateJsonExportPaths,
  profileStateJsonExportPaths
} from '../../persistence/profile-state/legacy-json/profile-state-export-path'
import {
  hasProfileStateAuthorityMarker,
  profileStateAuthorityMarkerPath
} from '../../persistence/profile-state/database/profile-state-authority-marker'
import {
  profileStateDatabaseBackups,
  profileStateDatabaseBackupsAsync
} from '../../persistence/profile-state/backup/profile-state-backup-path'
import {
  hasProfileStateDatabaseFiles,
  profileStateDatabaseFiles
} from '../../persistence/profile-state/database/profile-state-storage-classification'
import { isFileMissing } from '#shared/errors/errno-code'
import { isPlainRecord } from '#shared/validation/plain-record'

// Keep the pre-ready graph small; this stable ID mirrors DEFAULT_LOCAL_ORCA_PROFILE_ID.
const DEFAULT_LOCAL_PROFILE_ID = 'local-default'

/** `null` means malformed index; `undefined` means a pre-profile legacy install. */
export function readActiveProfileId(userDataPath: string): string | null | undefined {
  const indexPath = join(userDataPath, 'orca-profile-index.json')
  const candidates = [indexPath, `${indexPath}.bak`].filter(existsSync)
  if (candidates.length === 0) {
    return undefined
  }
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf-8'))
      if (!isPlainRecord(parsed) || typeof parsed.activeProfileId !== 'string') {
        continue
      }
      if (
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(parsed.activeProfileId) &&
        Array.isArray(parsed.profiles) &&
        parsed.profiles.some(
          (profile) => isPlainRecord(profile) && profile.id === parsed.activeProfileId
        )
      ) {
        return parsed.activeProfileId
      }
    } catch {
      // A torn primary can still have a valid recovery index.
    }
  }
  return null
}

/** Read JSON only when no profile database is present; pre-ready cannot open SQLite safely. */
export function readPersistedHttp1CompatibilityMode(userDataPath: string): boolean {
  const activeProfileId = readActiveProfileId(userDataPath)
  if (activeProfileId === null) {
    return false
  }

  const profileDataFile =
    activeProfileId === undefined
      ? undefined
      : join(userDataPath, 'profiles', activeProfileId, 'orca-data.json')
  const profileDatabaseFile =
    activeProfileId === undefined
      ? undefined
      : join(userDataPath, 'profiles', activeProfileId, 'profile-state.db')
  // SQLite is authoritative once present; a missing marker therefore fails closed.
  if (profileDatabaseFile !== undefined && hasProfileStateDatabaseFiles(profileDatabaseFile)) {
    return false
  }

  if (
    activeProfileId !== undefined &&
    activeProfileId !== DEFAULT_LOCAL_PROFILE_ID &&
    (profileDataFile === undefined || !existsSync(profileDataFile))
  ) {
    // Unseeded non-default profiles use defaults; install-level JSON belongs to another profile.
    return false
  }
  const dataFile = profileDataFile ?? join(userDataPath, 'orca-data.json')
  // Lost SQLite authority must not revive stale JSON in the pre-ready path.
  try {
    if (
      hasProfileStateAuthorityMarker(
        profileDatabaseFile ?? join(dirname(dataFile), 'profile-state.db')
      ) ||
      profileStateJsonExportPaths(dataFile).length > 0 ||
      profileStateDatabaseBackups(
        profileDatabaseFile ?? join(dirname(dataFile), 'profile-state.db')
      ).length > 0
    ) {
      return false
    }
  } catch {
    return false
  }
  if (!existsSync(dataFile)) {
    return false
  }

  try {
    const parsed: unknown = JSON.parse(readFileSync(dataFile, 'utf-8'))
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed.settings)) {
      return false
    }
    return parsed.settings.electronHttp1CompatibilityMode === true
  } catch {
    return false
  }
}

/** Refuse pre-ready settings when evidence of a missing SQLite authority remains. */
export function hasMissingProfileStateDatabaseWithRetainedAuthority(
  userDataPath: string,
  profileId: string
): boolean {
  const profileDirectory = join(userDataPath, 'profiles', profileId)
  const databaseFile = join(profileDirectory, 'profile-state.db')
  if (hasProfileStateDatabaseFiles(databaseFile)) {
    return false
  }
  const dataFile = join(profileDirectory, 'orca-data.json')
  try {
    return (
      hasProfileStateAuthorityMarker(databaseFile) ||
      profileStateJsonExportPaths(dataFile).length > 0 ||
      profileStateDatabaseBackups(databaseFile).length > 0
    )
  } catch {
    return true
  }
}

/** `hasMissingProfileStateDatabaseWithRetainedAuthority` for a running app, which must not block on disk. */
export async function lostProfileStateDatabaseKeepsAuthority(
  userDataPath: string,
  profileId: string
): Promise<boolean> {
  const profileDirectory = join(userDataPath, 'profiles', profileId)
  const databaseFile = join(profileDirectory, 'profile-state.db')
  try {
    const names = await readdir(profileDirectory)
    if (profileStateDatabaseFiles(databaseFile).some((file) => names.includes(basename(file)))) {
      return false
    }
    return (
      names.includes(basename(profileStateAuthorityMarkerPath(databaseFile))) ||
      parseProfileStateJsonExportPaths(join(profileDirectory, 'orca-data.json'), names).length >
        0 ||
      (await profileStateDatabaseBackupsAsync(databaseFile)).length > 0
    )
  } catch (error) {
    return !isFileMissing(error)
  }
}
