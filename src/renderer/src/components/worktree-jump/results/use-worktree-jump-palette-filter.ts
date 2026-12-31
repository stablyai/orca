import { useMemo } from 'react'
import { projectFilterRepos } from '@/lib/workspace/sidebar-visibility/project-filter-index'
import { useShallow } from '@/store/shallow'
import { buildSidebarHostOptions } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import { getProjectGroupExecutionHostIdForRows } from '../../../../../shared/sidebar-list/hosts/host-filtering'
import {
  buildPaletteFilterModel,
  buildPaletteProjectCatalog,
  buildPaletteSettingsFilterIndex
} from '@/components/cmd-j/palette-filter-options'
import {
  buildPaletteFilterPredicate,
  buildPaletteSettingsFilterPredicate,
  expandPaletteFilterHostIds,
  isPaletteFilterActive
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
  | 'projectGroups'
  | 'projectGrouping'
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
  projectGroups,
  projectGrouping,
  filterSelection: selection
}: WorktreeJumpPaletteFilterInput) {
  const listed = projectFilterRepos(repos)
  const catalog = useMemo(
    () => buildPaletteProjectCatalog(repos, projectGrouping, listed),
    [repos, projectGrouping, listed]
  )
  const { index, repoById: repoMap } = catalog
  // A reorder can change the representative without changing the selected project.
  const chipFilter = useMemo(
    () =>
      selection.repoIds.length
        ? { ...selection, repoIds: index.representatives(selection.repoIds).sort() }
        : selection,
    [index, selection]
  )
  // Recent-tab snapshots key on filter identity, not the current representative or catalog order.
  const stableIds = useShallow((ids: readonly string[]) => ids)
  const repoIds = stableIds(
    useMemo(
      () => (selection.repoIds.length ? index.expand(selection.repoIds).sort() : selection.repoIds),
      [index, selection.repoIds]
    )
  )
  const filter = useMemo(
    () => ({ hostIds: selection.hostIds, repoIds }),
    [selection.hostIds, repoIds]
  )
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
  const { projectHostSetups } = projectGrouping
  const settingsFilterIndex = useMemo(
    () => buildPaletteSettingsFilterIndex({ repos, projectHostSetups, defaultHostId }),
    [defaultHostId, projectHostSetups, repos]
  )
  const filterModel = useMemo(
    () =>
      buildPaletteFilterModel({
        catalog,
        hostIdsByRepoId: settingsFilterIndex.hostIdsByRepoId,
        worktrees: workspaces,
        hostOptions,
        projectGroups,
        defaultHostId
      }),
    [catalog, settingsFilterIndex, workspaces, hostOptions, projectGroups, defaultHostId]
  )
  const filterActive = isPaletteFilterActive(filter)
  const hostFilterActive = filter.hostIds.length > 0
  const filterPredicate = useMemo(
    () => buildPaletteFilterPredicate(filter, filterModel),
    [filter, filterModel]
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
    chipFilter,
    filter,
    filterActive,
    hostFilterActive,
    filterPredicate,
    matchesProjectSettingsRepoId,
    groupHostIdByGroupId
  }
}

export type WorktreeJumpPaletteFilter = ReturnType<typeof useWorktreeJumpPaletteFilter>
