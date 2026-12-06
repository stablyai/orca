import type { AppState } from '@/store/types'
import {
  canLocateMovedFolder,
  type MovedFolderTarget
} from '@/lib/workspace/paths/use-locate-moved-folder'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import type { PanePtyBinding } from '../pty-connection/pane-pty-binding'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'

export function getMovedFolderTargetForTerminal(
  state: AppState,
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
