import { useEffect, useMemo } from 'react'
import { getFolderWorkspaceStatusRequestDependencies } from '@/store/folder-workspaces/folder-path-status'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useFolderWorkspacePathStatusCacheExpiryTick } from '@/lib/workspace/paths/folder-workspace-path-status-cache-expiry'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { folderPathStatusRequestForRow, type RoutedRequest } from './folder-path-status-routing'
import { recomputeOn } from '@/lib/recompute-on'

const EMPTY_DEPENDENCIES: readonly string[] = []

function createFolderPathStatusDependenciesSelector(requests: ReadonlyMap<string, RoutedRequest>) {
  let repos: AppState['repos'] | undefined
  let groups: AppState['projectGroups'] | undefined
  let folders: AppState['folderWorkspaces'] | undefined
  let ssh: AppState['sshConnectionStates'] | undefined
  let connectionIds: string[] = []
  let membership = ''
  let result = EMPTY_DEPENDENCIES
  return (state: AppState) => {
    if (requests.size === 0) {
      return EMPTY_DEPENDENCIES
    }
    const nextFolders = selectFolderWorkspaces(state)
    if (
      repos === state.repos &&
      groups === state.projectGroups &&
      folders === nextFolders &&
      ssh === state.sshConnectionStates
    ) {
      return result
    }
    if (repos !== state.repos || groups !== state.projectGroups || folders !== nextFolders) {
      const dependencies = [...requests.values()].map(({ request, options }) =>
        getFolderWorkspaceStatusRequestDependencies(state, request, options)
      )
      membership = JSON.stringify(
        dependencies.map((value) => value && [value.scope, value.repoFingerprint])
      )
      connectionIds = [
        ...new Set(dependencies.flatMap((value) => (value ? [...value.relevantConnectionIds] : [])))
      ].sort()
    }
    repos = state.repos
    groups = state.projectGroups
    folders = nextFolders
    ssh = state.sshConnectionStates
    let next: string[] | undefined
    if (result[0] !== membership || result.length !== connectionIds.length + 1) {
      next = [membership]
    }
    for (let index = 0; index < connectionIds.length; index++) {
      const status = state.sshConnectionStates.get(connectionIds[index]!)?.status ?? 'missing'
      if (next || result[index + 1] !== status) {
        next ??= [...result]
        next[index + 1] = status
      }
    }
    if (next) {
      result = next
    }
    return result
  }
}

// Refresh rendered folder paths and ignore expired negative results while reprobes run.
export function useFolderWorkspacePathStatusRows(args: {
  allRepoIds: string[]
  repoMap: Map<string, Repo>
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
}) {
  const { allRepoIds, repoMap, projectGroups, folderWorkspaces } = args
  const {
    folderWorkspacePathStatuses,
    fetchFolderWorkspacePathStatus,
    getFolderWorkspacePathStatusCacheKey,
    getFreshFolderWorkspacePathStatus
  } = useAppStore(
    useShallow((s) => ({
      folderWorkspacePathStatuses: s.folderWorkspacePathStatuses,
      fetchFolderWorkspacePathStatus: s.fetchFolderWorkspacePathStatus,
      getFolderWorkspacePathStatusCacheKey: s.getFolderWorkspacePathStatusCacheKey,
      getFreshFolderWorkspacePathStatus: s.getFreshFolderWorkspacePathStatus
    }))
  )
  const folderPathStatusRepoMembershipKey = useMemo(
    () =>
      allRepoIds
        .map((repoId) => {
          const repo = repoMap.get(repoId)
          return `${repoId}:${repo?.path ?? ''}:${repo?.projectGroupId ?? ''}:${repo?.connectionId ?? ''}`
        })
        .join('\0'),
    [allRepoIds, repoMap]
  )
  const folderPathStatusCacheExpiryTick = useFolderWorkspacePathStatusCacheExpiryTick(
    folderWorkspacePathStatuses
  )
  const groupsById = useMemo(() => Map.groupBy(projectGroups, (group) => group.id), [projectGroups])
  const requests = useMemo(() => {
    const requests = new Map<string, RoutedRequest>()
    const addRequest = (row: ProjectGroup | FolderWorkspace): void => {
      const route = folderPathStatusRequestForRow(row, groupsById)
      if (route) {
        requests.set(getFolderWorkspacePathStatusCacheKey(route.request, route.options), route)
      }
    }
    for (const group of projectGroups) {
      if (group.parentPath) {
        addRequest(group)
      }
    }
    for (const workspace of folderWorkspaces) {
      addRequest(workspace)
    }
    return requests
  }, [folderWorkspaces, groupsById, getFolderWorkspacePathStatusCacheKey, projectGroups])
  const selectDependencies = useMemo(
    () => createFolderPathStatusDependenciesSelector(requests),
    [requests]
  )
  const dependencies = useAppStore(selectDependencies)
  useEffect(() => {
    for (const { request, options } of requests.values()) {
      void fetchFolderWorkspacePathStatus(request, { force: true, ...options })
    }
  }, [fetchFolderWorkspacePathStatus, folderPathStatusRepoMembershipKey, dependencies, requests])
  // Why: status writes and expiry ticks renew the getter so an expired negative status can't keep
  // folder workspaces disabled while a refresh is in flight.
  const getCachedFolderWorkspacePathStatus = useMemo(
    () =>
      recomputeOn(
        [folderWorkspacePathStatuses, folderPathStatusCacheExpiryTick],
        () => (row: ProjectGroup | FolderWorkspace) => {
          const route = folderPathStatusRequestForRow(row, groupsById)
          return route ? getFreshFolderWorkspacePathStatus(route.request, route.options) : null
        }
      ),
    [
      folderWorkspacePathStatuses,
      folderPathStatusCacheExpiryTick,
      groupsById,
      getFreshFolderWorkspacePathStatus
    ]
  )
  return getCachedFolderWorkspacePathStatus
}
