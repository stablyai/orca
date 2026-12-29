/** Whether Orca's own move of a distro could have anything to do; never opens a drive or the distro. */
import type { Store } from '../../persistence/loading-store/store'
import { wslMoveDriveLettersInUse } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-mapped-drives'
import type { WslMoveScopeState } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-scope'
import { mayHaveWslMoveWork } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-untaken-projects'
import { getWorktreeMirrorDistro } from '../../workspaces/execution-host/project-runtime-git-options'
import { reverifyWslMappedDriveLetters } from '../../wsl/filesystem/wsl-mapped-drive-verification'
import { wslMoveDistroMappedDrivesLastKnown } from './wsl-move-mapped-drive-ports'

export async function mayHaveLocalWslMoveWork(
  store: Store,
  userDataPath: string,
  distro: string
): Promise<boolean> {
  const catalog = (): WslMoveScopeState => ({
    repos: store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces(),
    projectGroups: store.getProjectGroups(),
    gitDistroOf: (repo) => getWorktreeMirrorDistro(store, repo)
  })
  const rows = catalog()
  if (mayHaveWslMoveWork(userDataPath, rows, distro, {})) {
    return true
  }
  const letters = process.platform === 'win32' ? wslMoveDriveLettersInUse(rows) : []
  if (letters.length === 0) {
    return false
  }
  // A drive remapped while Orca was closed: its saved answer may still name the old place.
  await reverifyWslMappedDriveLetters(letters)
  const mappedDrives = wslMoveDistroMappedDrivesLastKnown(store, distro, {
    droppingLostHold: true
  })
  // Read again: a project may have been added meanwhile.
  return (
    mappedDrives === 'unverifiable' ||
    mayHaveWslMoveWork(userDataPath, catalog(), distro, { mappedDrives })
  )
}
