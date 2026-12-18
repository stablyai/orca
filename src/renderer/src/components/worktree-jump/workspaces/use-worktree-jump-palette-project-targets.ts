import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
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
  const t = useTranslate()
  const builtInActions = recomputeOn([t], getCmdJQuickActions)
  const actionResults = useMemo(
    () =>
      buildCmdJActionResults([
        ...builtInActions,
        ...buildPluginNewFileQuickActions(pluginNewFiles),
        ...buildPluginQuickActions(pluginCommands, floatingWorkspaceShortcutsActive)
      ]),
    [builtInActions, floatingWorkspaceShortcutsActive, pluginCommands, pluginNewFiles]
  )
  const renderableProjectRepoIds = useMemo(() => {
    const ids = new Set<string>()
    for (const worktree of workspaces) {
      if (!worktree.isArchived) {
        ids.add(worktree.repoId)
      }
    }
    for (const repo of repos) {
      // A VM create's project is not a target until the create adopts its checkout.
      if ((worktreesByRepo[repo.id]?.length ?? 0) === 0 && !pendingVmRepoIds.has(repo.id)) {
        ids.add(repo.id)
      }
    }
    for (const repoId of buildImportedWorktreesCardCandidates({
      repos,
      detectedWorktreesByRepo,
      visibilityDefaultsByHost: worktreeVisibilityDefaultsByHost
    }).keys()) {
      ids.add(repoId)
    }
    for (const creation of Object.values(pendingWorktreeCreations)) {
      ids.add(creation.request.repoId)
    }
    return ids
  }, [
    workspaces,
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
        renderableRepoIds: renderableProjectRepoIds
      }),
    [projectGroups, projectHostSetups, groupingSettings, projects, renderableProjectRepoIds, repos]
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
            renderableRepoIds: renderableProjectRepoIds
          })
            .filter((result) => {
              if (!filterPredicate) {
                return true
              }
              return result.kind === 'project'
                ? filterPredicate.matchesProjectRowKey(result.rowKey)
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
      renderableProjectRepoIds,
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
