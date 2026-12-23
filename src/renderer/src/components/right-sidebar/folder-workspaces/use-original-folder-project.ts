import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import type { Project } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { Worktree } from '../../../../../shared/worktree/types'

export function useOriginalFolderProject(
  repo: Repo | null | undefined,
  worktree: Worktree | null | undefined
): Project | null {
  const localParent =
    repo &&
    worktree?.isMainWorktree &&
    !worktree.taskFolderRoot &&
    isFolderRepo(repo) &&
    isRepoOnCatalogHost(repo) &&
    !isWebClientLocation() &&
    !parseWslUncPath(repo.path) &&
    (!worktree.hostId || worktree.hostId === LOCAL_EXECUTION_HOST_ID)
  const setups = useAppStoreKey('projectHostSetups', (projectHostSetups) =>
    localParent ? projectHostSetups : null
  )
  const projects = useAppStoreKey('projects', (projects) => (localParent ? projects : null))
  const setup = setups?.find((s) => s.repoId === repo?.id && s.hostId === LOCAL_EXECUTION_HOST_ID)
  const project = setup && projects?.find((p) => p.id === setup.projectId)
  return project?.members?.some((m) => m.kind === 'git') ? project : null
}
