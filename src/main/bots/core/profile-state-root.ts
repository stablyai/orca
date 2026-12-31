// Shared profile state root: standard setups share `~/.orca`, isolated profiles stay under `<userData>`.
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

export type ProfileStatePaths = {
  userData: string
  appData: string
  home: string
  xdgDataHome?: string
}

// A shared-home SSH server's per-machine data root, `~/.orca-<machine key prefix>`.
const MACHINE_DATA_ROOT = /^\.orca-[a-f0-9]{8}$/u

function defaultAppDataPath(home: string): string {
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support')
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA || join(home, 'AppData', 'Roaming')
  }
  return process.env.XDG_CONFIG_HOME || join(home, '.config')
}

function resolveProfileStatePaths(userDataPath?: string): ProfileStatePaths {
  const home = homedir()
  const hasEnv = hasAppEnvironment()
  const userData = userDataPath ?? (hasEnv ? getCanonicalUserDataPath() : join(home, '.orca'))
  const appData = hasEnv ? getAppEnvironment().getPath('appData') : defaultAppDataPath(home)
  return {
    userData,
    appData,
    home,
    xdgDataHome: process.env.XDG_DATA_HOME || undefined
  }
}

const standardDataFolders = (paths: ProfileStatePaths): string[] => [
  join(paths.appData, 'orca'),
  join(paths.appData, 'orca-dev'),
  join(paths.home, '.orca'),
  ...(paths.xdgDataHome ? [join(paths.xdgDataHome, 'Orca')] : [])
]

/** Every data folder whose Orca keeps its bots in the same place as this one, this one included. */
export function dataFoldersSharingState(paths = resolveProfileStatePaths()): string[] {
  return profileStateRoot(paths) === paths.userData
    ? [paths.userData]
    : [...new Set([paths.userData, ...standardDataFolders(paths)])]
}

/** `~/.orca` for every profile a real setup runs on (desktop, shared dev, orcad's defaults,
 *  shared-home servers), `<userData>` for any other data folder so isolated runs stay self-contained. */
export function profileStateRoot(paths: ProfileStatePaths = resolveProfileStatePaths()): string {
  // Case-folded: app.setName can recase a default profile's path on case-insensitive disks.
  const comparable = (path: string) => normalizeRuntimePathForComparison(path).toLowerCase()
  const userData = comparable(paths.userData)
  const standardProfiles = standardDataFolders(paths).map(comparable)
  const machineDataRoot =
    comparable(dirname(paths.userData)) === comparable(paths.home) &&
    MACHINE_DATA_ROOT.test(basename(userData))
  return standardProfiles.includes(userData) || machineDataRoot
    ? join(paths.home, '.orca')
    : paths.userData
}

/** Connector state folder: `~/.orca/<connector>` on standard profiles, `<userData>/<connector>` otherwise. */
export function connectorStateFolder(
  connector: string,
  userDataPath?: string,
  paths?: Omit<ProfileStatePaths, 'userData'>
): string {
  const resolved = paths
    ? { ...paths, userData: userDataPath ?? join(paths.home, '.orca') }
    : resolveProfileStatePaths(userDataPath)
  return join(profileStateRoot(resolved), connector)
}
