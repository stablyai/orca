import { useAppStore } from '../index'
import { useAppStoreFields, useAppStoreKey } from '../use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { getIndexedRepoMap as getCachedRepoMap } from './repository-catalog-index'
import { selectRepoByIdForActiveWorkspace } from './active-workspace-repository'

export const useRepos = () => useAppStoreKey('repos')

export const useActiveRepo = () =>
  useAppStore(useShallow((s) => selectRepoByIdForActiveWorkspace(s, s.activeRepoId)))

export const useRepoMap = () => useAppStoreKey('repos', (repos) => getCachedRepoMap(repos))

export const useRepoById = (repoId: string | null) =>
  useAppStoreFields(
    ['repos', 'activeRepoId', 'activeWorkspaceExecutionHostId'],
    ({ repos, activeRepoId, activeWorkspaceExecutionHostId }) =>
      selectRepoByIdForActiveWorkspace(
        { repos, activeRepoId, activeWorkspaceExecutionHostId },
        repoId
      )
  )
