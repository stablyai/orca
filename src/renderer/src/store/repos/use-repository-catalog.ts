import { useAppStore } from '../index'
import { useAppStoreKeys3 } from '../use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { getIndexedRepoMap as getCachedRepoMap } from './repository-catalog-index'
import { selectRepoByIdForActiveWorkspace } from './active-workspace-repository'

export const useRepos = () => useAppStore((s) => s.repos)

export const useActiveRepo = () =>
  useAppStore(useShallow((s) => selectRepoByIdForActiveWorkspace(s, s.activeRepoId)))

export const useRepoMap = () => useAppStore((s) => getCachedRepoMap(s.repos))

export const useRepoById = (repoId: string | null) =>
  useAppStoreKeys3(
    'repos',
    'activeRepoId',
    'activeWorkspaceExecutionHostId',
    (repos, activeRepoId, activeWorkspaceExecutionHostId) =>
      selectRepoByIdForActiveWorkspace(
        { repos, activeRepoId, activeWorkspaceExecutionHostId },
        repoId
      )
  )
