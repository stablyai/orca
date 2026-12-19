import { existsSync, statSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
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
  for (const root of new Set(roots)) {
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

export const ORCA_FOLDER_NAMES = ['orca', 'Orca', 'orca-dev', 'orca-dev-wt']
export const ORCA_FOLDER_PARENTS = ['.config', '.local/share', 'Library/Application Support']

/** Every default folder an Orca desktop app, server or relay keeps in an account. */
export function knownOrcaAccountRoots(
  home: string,
  env: NodeJS.ProcessEnv,
  extraParents: readonly string[] = [],
  platform: NodeJS.Platform = process.platform
): string[] {
  const windowsRoamingParents =
    platform === 'win32'
      ? [home, env.USERPROFILE?.trim()]
          .filter((dir): dir is string => Boolean(dir))
          .map((dir) => join(dir, 'AppData', 'Roaming'))
      : []
  const parents = [
    ...ORCA_FOLDER_PARENTS.map((parent) => join(home, parent)),
    ...windowsRoamingParents,
    ...[env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.APPDATA, ...extraParents]
      .map((dir) => dir?.trim())
      .filter((dir): dir is string => Boolean(dir))
  ]
  const isAbsolutePath = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const inheritedRoots = [env.ORCA_USER_DATA_PATH, env.ORCA_USER_DATA].filter(
    (dir): dir is string => typeof dir === 'string' && dir.length > 0 && isAbsolutePath(dir)
  )
  return [
    ...new Set([
      ...inheritedRoots,
      join(home, '.orca'),
      join(home, '.orca-remote'),
      ...parents.flatMap((parent) => ORCA_FOLDER_NAMES.map((name) => join(parent, name)))
    ])
  ]
}
