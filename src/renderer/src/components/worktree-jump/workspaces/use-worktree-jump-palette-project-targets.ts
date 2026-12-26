import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import {
  resolveWorktreeFilterHostId,
  resolveWorktreeFilterRepoKey
} from '@/components/cmd-j/palette-filter-options'
import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMemo } from 'react'
import { buildImportedWorktreesCardCandidates } from '@/components/sidebar/worktree-list/listing/imported-worktrees-card-candidates'
import {
  hasCmdJProjectSearchCandidates,
  searchCmdJProjectResults
} from '@/components/cmd-j/palette-project-results'
import {
  buildCmdJActionResults,
  buildCmdJSettingsResults
} from '@/components/cmd-j/palette-results'
import { getCmdJQuickActions } from '@/components/cmd-j/quick-actions'
import { filterPaletteSettingsResults } from '@/components/cmd-j/palette-filter'
import {
  buildPluginNewFileQuickActions,
  buildPluginQuickActions
} from '@/components/cmd-j/plugin-quick-actions'
import type { ProjectTargetPaletteItem } from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteFilter } from '../results/use-worktree-jump-palette-filter'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteWorktrees } from './use-worktree-jump-palette-worktrees'

type WorktreeJumpPaletteProjectTargetsInput = WorktreeJumpPaletteStoreState &
  WorktreeJumpPaletteFilter &
  Pick<WorktreeJumpPaletteLocalState, 'deferredQuery'> &
  Pick<WorktreeJumpPaletteWorktrees, 'hasQuery'>

export function useWorktreeJumpPaletteProjectTargets({
  settingsSections,
  pluginCommands,
  pluginNewFiles,
  workspaces,
  repos,
  worktreesByRepo,
  pendingVmRepoIds,
  detectedWorktreesByRepo,
  worktreeVisibilityDefaultsByHost,
  pendingWorktreeCreations,
  projectGroups,
  projects,
  projectHostSetups,
  hasQuery,
  deferredQuery,
  filterPredicate,
  filterModel,
  matchesProjectSettingsRepoId,
  groupHostIdByGroupId,
  defaultHostId
}: WorktreeJumpPaletteProjectTargetsInput) {
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const groupingSettings = useAppStoreKey('settings', (settings) =>
    getProjectGroupingSettings(settings)
  )
  const baseSettingsResults = useMemo(
    () => buildCmdJSettingsResults(settingsSections),
    [settingsSections]
  )
  const settingsResults = useMemo(
    () => filterPaletteSettingsResults(baseSettingsResults, matchesProjectSettingsRepoId),
    [baseSettingsResults, matchesProjectSettingsRepoId]
  )
  const actionResults = useMemo(
    () =>
      buildCmdJActionResults([
        ...getCmdJQuickActions(),
        ...buildPluginNewFileQuickActions(pluginNewFiles),
        ...buildPluginQuickActions(pluginCommands, floatingWorkspaceShortcutsActive)
      ]),
    [floatingWorkspaceShortcutsActive, pluginCommands, pluginNewFiles]
  )
  const renderableProjectRepoKeys = useMemo(() => {
    const ids = new Set<string>()
    for (const worktree of workspaces) {
      if (!worktree.isArchived) {
        const hostId = resolveWorktreeFilterHostId(worktree, filterModel)
        ids.add(resolveWorktreeFilterRepoKey(worktree, hostId, filterModel.hostIdsByRepoId))
      }
    }
    for (const repo of repos) {
      // A VM create's project is not a target until the create adopts its checkout.
      if ((worktreesByRepo[repo.id]?.length ?? 0) === 0 && !pendingVmRepoIds.has(repo.id)) {
        ids.add(getRepoHostIdentity(repo))
      }
    }
    for (const { repo } of buildImportedWorktreesCardCandidates({
      repos,
      allRepos: repos,
      detectedWorktreesByRepo,
      visibilityDefaultsByHost: worktreeVisibilityDefaultsByHost
    }).values()) {
      ids.add(getRepoHostIdentity(repo))
    }
    for (const creation of Object.values(pendingWorktreeCreations)) {
      const { repoId } = creation.request
      const hostId = creation.request.executionHostId ?? defaultHostId
      ids.add(resolveWorktreeFilterRepoKey({ repoId }, hostId, filterModel.hostIdsByRepoId))
    }
    return ids
  }, [
    workspaces,
    filterModel,
    defaultHostId,
    detectedWorktreesByRepo,
    pendingWorktreeCreations,
    repos,
    worktreeVisibilityDefaultsByHost,
    worktreesByRepo,
    pendingVmRepoIds
  ])
  const hasAnyProjectSearchCandidates = useMemo(
    () =>
      hasCmdJProjectSearchCandidates({
        projectGroups,
        repos,
        projects,
        projectHostSetups,
        groupingSettings,
        renderableRepoKeys: renderableProjectRepoKeys
      }),
    [projectGroups, projectHostSetups, groupingSettings, projects, renderableProjectRepoKeys, repos]
  )
  const projectTargetItems = useMemo<ProjectTargetPaletteItem[]>(
    () =>
      hasQuery
        ? searchCmdJProjectResults({
            query: deferredQuery,
            projectGroups,
            repos,
            projects,
            projectHostSetups,
            groupingSettings,
            renderableRepoKeys: renderableProjectRepoKeys
          })
            .filter((result) => {
              if (!filterPredicate) {
                return true
              }
              return result.kind === 'project'
                ? filterPredicate.matchesProjectRowKey(result.projectKey)
                : filterPredicate.matchesGroupHostId(
                    groupHostIdByGroupId.get(result.id.slice('project-group:'.length)) ??
                      defaultHostId
                  )
            })
            .map((result) => ({ id: result.id, type: 'project-target' as const, result }))
        : [],
    [
      deferredQuery,
      defaultHostId,
      filterPredicate,
      groupHostIdByGroupId,
      hasQuery,
      projectGroups,
      projectHostSetups,
      groupingSettings,
      projects,
      renderableProjectRepoKeys,
      repos
    ]
  )
  return {
    settingsResults,
    actionResults,
    hasAnyProjectSearchCandidates,
    projectTargetItems
  }
}

export type WorktreeJumpPaletteProjectTargets = ReturnType<
  typeof useWorktreeJumpPaletteProjectTargets
>
