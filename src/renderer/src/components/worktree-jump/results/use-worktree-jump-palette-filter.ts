import { useMemo } from 'react'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import { buildSidebarHostOptions } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import { getProjectGroupExecutionHostIdForRows } from '../../../../../shared/sidebar-list/hosts/host-filtering'
import {
  buildPaletteFilterModel,
  buildPaletteSettingsFilterIndex
} from '@/components/cmd-j/palette-filter-options'
import {
  buildPaletteFilterPredicate,
  buildPaletteSettingsFilterPredicate,
  expandPaletteFilterHostIds,
  isPaletteFilterActive,
  paletteFilterForResolvedSelection,
  resolvePaletteFilterSelection
} from '@/components/cmd-j/palette-filter'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import { getSettingsFocusedExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'

type WorktreeJumpPaletteFilterInput = Pick<
  WorktreeJumpPaletteStoreState,
  | 'repos'
  | 'settings'
  | 'sshTargetLabels'
  | 'sshConnectionStates'
  | 'runtimeEnvironments'
  | 'runtimeStatusByEnvironmentId'
  | 'workspaces'
  | 'projects'
  | 'projectHostSetups'
  | 'projectGroups'
> &
  Pick<WorktreeJumpPaletteLocalState, 'filterSelection'>

export function useWorktreeJumpPaletteFilter({
  repos,
  settings,
  sshTargetLabels,
  sshConnectionStates,
  runtimeEnvironments,
  runtimeStatusByEnvironmentId,
  workspaces,
  projects,
  projectHostSetups,
  projectGroups,
  filterSelection
}: WorktreeJumpPaletteFilterInput) {
  const repoMap = useMemo(() => new Map(repos.map((repo) => [repo.id, repo])), [repos])
  const repoByHostIdentity = useMemo(
    () => new Map(repos.map((repo) => [getRepoHostIdentity(repo), repo])),
    [repos]
  )
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  const hostOptions = useMemo(
    () =>
      buildSidebarHostOptions({
        repos: [
          ...repos,
          ...workspaces.map((workspace) => ({
            executionHostId: getPaletteWorktreeExecutionHostId(workspace)
          }))
        ],
        sshTargetLabels,
        sshConnectionStates,
        settings,
        runtimeEnvironments,
        runtimeStatusByEnvironmentId,
        hostLabelOverrides
      }),
    [
      repos,
      workspaces,
      sshTargetLabels,
      sshConnectionStates,
      settings,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      hostLabelOverrides
    ]
  )
  const canCreateWorktree = repos.length > 0
  const defaultHostId = useMemo(() => getSettingsFocusedExecutionHostId(settings), [settings])
  const groupingSettings = getProjectGroupingSettings(settings)
  const filterModel = useMemo(
    () =>
      buildPaletteFilterModel({
        repos,
        worktrees: workspaces,
        hostOptions,
        projects,
        projectHostSetups,
        groupingSettings,
        defaultHostId
      }),
    [workspaces, defaultHostId, hostOptions, projectHostSetups, groupingSettings, projects, repos]
  )
  const resolvedSelection = useMemo(
    () => resolvePaletteFilterSelection(filterSelection, hostOptions, filterModel.hosts),
    [filterSelection, hostOptions, filterModel.hosts]
  )
  const filter = useMemo(
    () => paletteFilterForResolvedSelection(resolvedSelection),
    [resolvedSelection]
  )
  const filterActive = isPaletteFilterActive(filter)
  const hostFilterActive = filter.hostIds.length > 0
  const filterPredicate = useMemo(
    () => buildPaletteFilterPredicate(filter, filterModel),
    [filter, filterModel]
  )
  const settingsFilterIndex = useMemo(
    () => buildPaletteSettingsFilterIndex({ repos, projectHostSetups, defaultHostId }),
    [defaultHostId, projectHostSetups, repos]
  )
  // Why a joined key: host options rebuild on every workspace activity stamp, which must not
  // re-filter and re-rank Settings. Host ids hold no line breaks.
  const settingsHostIdsKey = expandPaletteFilterHostIds(
    filter.hostIds,
    filterModel.equivalentHostIdsById
  ).join('\n')
  const matchesProjectSettingsRepoId = useMemo(
    () =>
      buildPaletteSettingsFilterPredicate(
        {
          hostIds: settingsHostIdsKey ? settingsHostIdsKey.split('\n') : [],
          repoIds: filter.repoIds
        },
        settingsFilterIndex
      ),
    [filter.repoIds, settingsFilterIndex, settingsHostIdsKey]
  )
  const groupHostIdByGroupId = useMemo(
    () =>
      new Map(
        projectGroups.map((group) => [
          group.id,
          getProjectGroupExecutionHostIdForRows(group, defaultHostId)
        ])
      ),
    [defaultHostId, projectGroups]
  )

  return {
    repoMap,
    repoByHostIdentity,
    hostOptions,
    canCreateWorktree,
    defaultHostId,
    filterModel,
    filter,
    filterActive,
    hostFilterActive,
    filterPredicate,
    matchesProjectSettingsRepoId,
    groupHostIdByGroupId
  }
}

export type WorktreeJumpPaletteFilter = ReturnType<typeof useWorktreeJumpPaletteFilter>
