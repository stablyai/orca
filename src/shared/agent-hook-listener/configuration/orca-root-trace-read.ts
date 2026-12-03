import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../errors/definitive-filesystem-absence'
import { openDirectorySync } from '../../open-directory'

export type OrcaRootTrace = 'absent' | 'present' | 'unknown'

/**
 * Anything already inside one of Orca's own folders was left by an earlier Orca. `savedProfileMarkers` are
 * checked first so a saved profile costs one file check. Windows cannot read one entry without listing the
 * whole folder, so there an Orca folder that exists counts as a trace, even when empty.
 */
export function readOrcaRootTrace(
  roots: readonly string[],
  savedProfileMarkers: readonly string[] = [],
  listFolders = process.platform !== 'win32'
): OrcaRootTrace {
  if (savedProfileMarkers.some((marker) => existsSync(marker))) {
    return 'present'
  }
  let result: OrcaRootTrace = 'absent'
  for (const root of roots) {
    try {
      if (!listFolders) {
        statSync(root)
        return 'present'
      }
      const directory = openDirectorySync(root)
      try {
        if (directory.readSync() !== null) {
          return 'present'
        }
      } finally {
        directory.closeSync()
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        result = 'unknown'
      }
    }
  }
  return result
}

/** The files that mean a profile was saved in this data folder. */
export function savedOrcaProfileMarkers(userDataPath: string): string[] {
  return ['orca-profile-index.json', 'orca-profile-index.json.bak', 'orca-data.json'].map((name) =>
    join(userDataPath, name)
  )
}
