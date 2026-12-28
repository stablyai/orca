import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  type RuntimeDegradation,
  WSL_PROJECTS_DEGRADATION_CAPABILITY,
  WSL_PROJECTS_NEED_APP_CODE,
  WSL_PROJECTS_NEED_APP_MESSAGES
} from '#shared/remote-runtime/protocol/runtime-capability-degradation'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import type { Repo } from '#shared/repository/repo-types'
import {
  isLocalWslMoveRow,
  wslMoveHostDistro
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { bridgeDistroOf } from './wsl-bridge-offline'

type ProjectRows = {
  getRepos(): readonly Pick<
    Repo,
    'id' | 'path' | 'connectionId' | 'executionHostId' | 'orcadRetained'
  >[]
  getFolderWorkspaces(): readonly Pick<
    FolderWorkspace,
    'id' | 'folderPath' | 'connectionId' | 'executionHostId' | 'orcadRetained'
  >[]
}

/** True for `orca serve` on a Windows computer the user runs the app on; not a server Orca manages. */
export function isUserServeOnWindows(): boolean {
  return process.platform === 'win32' && !process.env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]
}

/** What `orca serve` can't do for this profile's WSL projects. Reads saved rows only, never a distro. */
export function serveWslProjectsDegradation(store: ProjectRows | null): RuntimeDegradation | null {
  if (!store || !isUserServeOnWindows()) {
    return null
  }
  const rows = [
    ...store.getRepos().map((repo) => ({ row: repo, path: repo.path, ref: { repoId: repo.id } })),
    ...store.getFolderWorkspaces().map((folder) => ({
      row: folder,
      path: folder.folderPath,
      ref: { folderWorkspaceId: folder.id }
    }))
  ].filter(({ row }) => isLocalWslMoveRow(row))
  const moved = rows.some(
    ({ row, ref }) => row.orcadRetained !== undefined || wslMoveHostDistro(ref) !== null
  )
  // A Windows drive seen through a distro needs its drive path, not a WSL host.
  if (!moved && !rows.some(({ path }) => bridgeDistroOf(path)?.drive === false)) {
    return null
  }
  const reason = moved ? 'moved' : 'in_distro'
  return {
    code: WSL_PROJECTS_NEED_APP_CODE,
    capability: WSL_PROJECTS_DEGRADATION_CAPABILITY,
    message: WSL_PROJECTS_NEED_APP_MESSAGES[reason],
    reason
  }
}
