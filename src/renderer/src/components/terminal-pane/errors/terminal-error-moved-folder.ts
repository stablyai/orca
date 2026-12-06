import {
  canLocateMovedFolder,
  LOCATE_MOVED_FOLDER_FIELDS,
  type MovedFolderTarget
} from '@/lib/workspace/paths/use-locate-moved-folder'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import type { PanePtyBinding } from '../pty-connection/pane-pty-binding'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'

export const MOVED_FOLDER_TERMINAL_FIELDS = [
  ...LOCATE_MOVED_FOLDER_FIELDS,
  'projectHostSetups'
] as const

export function getMovedFolderTargetForTerminal(
  state: Parameters<typeof canLocateMovedFolder>[0] &
    Parameters<typeof getProjectHostSetupProjectionFromState>[0],
  owner: ReturnType<PanePtyBinding['getOwnerContext']> | undefined
): MovedFolderTarget | null {
  const repo = owner?.repo
  if (
    owner?.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    !repo ||
    !isFolderRepo(repo) ||
    !isRepoOnCatalogHost(repo) ||
    !canLocateMovedFolder(state, repo)
  ) {
    return null
  }
  const setup = getProjectHostSetupProjectionFromState(state).setups.find(
    (candidate) => candidate.repoId === repo.id && candidate.hostId === LOCAL_EXECUTION_HOST_ID
  )
  return setup ? { rootPath: repo.path, setupId: setup.id } : null
}
