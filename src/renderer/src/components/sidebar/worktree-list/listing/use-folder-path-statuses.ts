import { useCallback, useEffect, useMemo, useState } from 'react'
import { getFolderWorkspaceStatusRequestDependencies } from '@/store/folder-workspaces/folder-path-status'
import { shallow } from '@/store/shallow'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useFolderWorkspacePathStatusCacheExpiryTick } from '@/lib/workspace/paths/folder-workspace-path-status-cache-expiry'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AppState } from '@/store/types'
import { getFolderPathStatusRouteOptionsForRows } from './folder-path-status-routing'
import { recomputeOn } from '@/lib/recompute-on'

type FolderPathStatusRequest = Parameters<AppState['fetchFolderWorkspacePathStatus']>[0]

type RoutedRequest = {
  request: FolderPathStatusRequest
  options: { runtimeEnvironmentId: string | null }
}
const EMPTY_DEPENDENCIES: readonly string[] = []

function createFolderPathStatusDependenciesSelector(requests: ReadonlyMap<string, RoutedRequest>) {
  let repos: AppState['repos'] | undefined
  let groups: AppState['projectGroups'] | undefined
  let folders: AppState['folderWorkspaces'] | undefined
  let ssh: AppState['sshConnectionStates'] | undefined
  let connectionIds: string[] = []
  let membership = ''
  let result = EMPTY_DEPENDENCIES
  return (
    state: Pick<AppState, 'repos' | 'projectGroups' | 'folderWorkspaces' | 'sshConnectionStates'>
  ) => {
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

type PathStatuses = AppState['folderWorkspacePathStatuses']
const NO_PATH_WARNINGS: PathStatuses = {}
const readNoPathWarning = (): null => null

// Only negative results affect warnings, activation and workspace creation.
function createPathWarningsSelector() {
  const cache = new WeakMap<PathStatuses, PathStatuses>()
  let warnings = NO_PATH_WARNINGS
  return (entries: PathStatuses): PathStatuses => {
    const cached = cache.get(entries)
    if (cached) {
      return cached
    }
    let next: PathStatuses | undefined
    for (const key in entries) {
      const entry = entries[key]
      if (entry?.status.exists === false) {
        next ??= {}
        next[key] = entry
      }
    }
    const result = next ?? NO_PATH_WARNINGS
    if (!shallow(warnings, result)) {
      warnings = result
    }
    cache.set(entries, warnings)
    return warnings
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
  const [selectPathWarnings] = useState(createPathWarningsSelector)
  const warnings = useAppStoreKey('folderWorkspacePathStatuses', selectPathWarnings)
  const {
    fetchFolderWorkspacePathStatus,
    getFolderWorkspacePathStatusCacheKey,
    getFreshFolderWorkspacePathStatus
  } = appStoreActions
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
  const folderPathStatusCacheExpiryTick = useFolderWorkspacePathStatusCacheExpiryTick(warnings)
  const projectGroupByIdForFolderPathStatus = useMemo(
    () => new Map(projectGroups.map((group) => [group.id, group])),
    [projectGroups]
  )
  const folderWorkspaceByIdForFolderPathStatus = useMemo(
    () => new Map(folderWorkspaces.map((workspace) => [workspace.id, workspace])),
    [folderWorkspaces]
  )
  const getFolderPathStatusRouteOptions = useCallback(
    (request: FolderPathStatusRequest) =>
      getFolderPathStatusRouteOptionsForRows({
        request,
        projectGroupsById: projectGroupByIdForFolderPathStatus,
        folderWorkspacesById: folderWorkspaceByIdForFolderPathStatus
      }),
    [folderWorkspaceByIdForFolderPathStatus, projectGroupByIdForFolderPathStatus]
  )
  const requests = useMemo(() => {
    const requests = new Map<string, RoutedRequest>()
    // Why: a request whose group row has not landed has no owner to ask, so it waits.
    const addRequest = (request: FolderPathStatusRequest): void => {
      const options = getFolderPathStatusRouteOptions(request)
      if (options) {
        requests.set(getFolderWorkspacePathStatusCacheKey(request, options), { request, options })
      }
    }
    for (const group of projectGroups) {
      if (group.parentPath) {
        addRequest({ scope: 'project-group' as const, projectGroupId: group.id })
      }
    }
    for (const workspace of folderWorkspaces) {
      addRequest({ scope: 'folder-workspace' as const, folderWorkspaceId: workspace.id })
    }
    return requests
  }, [
    folderWorkspaces,
    getFolderPathStatusRouteOptions,
    getFolderWorkspacePathStatusCacheKey,
    projectGroups
  ])
  const selectDependencies = useMemo(
    () => createFolderPathStatusDependenciesSelector(requests),
    [requests]
  )
  const dependencies = useAppStoreFields(
    ['repos', 'projectGroups', 'folderWorkspaces', 'sshConnectionStates'],
    selectDependencies
  )
  useEffect(() => {
    for (const { request, options } of requests.values()) {
      void fetchFolderWorkspacePathStatus(request, { force: true, ...options })
    }
  }, [
    fetchFolderWorkspacePathStatus,
    folderPathStatusRepoMembershipKey,
    dependencies,
    requests,
    folderWorkspaces,
    getFolderPathStatusRouteOptions,
    getFolderWorkspacePathStatusCacheKey,
    projectGroups
  ])
  // Invalidate warnings on routing changes or expiry, even while a check is pending.
  const getCachedFolderWorkspacePathStatus = useMemo(
    () =>
      warnings === NO_PATH_WARNINGS
        ? readNoPathWarning
        : recomputeOn(
            [dependencies, folderPathStatusCacheExpiryTick],
            () => (request: FolderPathStatusRequest) => {
              const options = getFolderPathStatusRouteOptions(request)
              if (!options || !warnings[getFolderWorkspacePathStatusCacheKey(request, options)]) {
                return null
              }
              return getFreshFolderWorkspacePathStatus(request, options)
            }
          ),
    [
      warnings,
      dependencies,
      folderPathStatusCacheExpiryTick,
      getFolderPathStatusRouteOptions,
      getFolderWorkspacePathStatusCacheKey,
      getFreshFolderWorkspacePathStatus
    ]
  )

  return getCachedFolderWorkspacePathStatus
}
