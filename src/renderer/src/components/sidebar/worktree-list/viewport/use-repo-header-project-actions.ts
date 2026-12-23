import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { getRepoOwnerWorktreeVisibilityDefaults } from '../../../../store/slices/worktrees/listing/worktree-visibility-defaults-by-host'
import { openRepoTasks } from '../rows/repo-header-open-tasks'
import type { RepoHeaderProjectActions } from '../rows/repo-header-project-actions'
import type { VirtualizedWorktreeViewportProps } from './viewport-props'

/** Stable project-header action bag so workspace switches do not re-render every header menu tree. */
export function useRepoHeaderProjectActions(
  props: Pick<
    VirtualizedWorktreeViewportProps,
    | 'handleOpenRepoSettings'
    | 'handleOpenWorktreeVisibility'
    | 'handleCreateGroupFromRepo'
    | 'handleMoveProjectToGroup'
    | 'handleRemoveProjectFromGroup'
    | 'handleRemoveProject'
    | 'handleCreateForRepo'
  >,
  settings: GlobalSettings | null
): RepoHeaderProjectActions {
  const worktreeVisibilityDefaultsByHost = useAppStoreKey('worktreeVisibilityDefaultsByHost')
  return useMemo<RepoHeaderProjectActions>(
    () => ({
      getWorktreeVisibilityDefaults: (repo) =>
        getRepoOwnerWorktreeVisibilityDefaults(repo, settings, worktreeVisibilityDefaultsByHost),
      onOpenRepoSettings: props.handleOpenRepoSettings,
      onOpenRepoTasks: openRepoTasks,
      onOpenWorktreeVisibility: props.handleOpenWorktreeVisibility,
      onCreateGroupFromRepo: props.handleCreateGroupFromRepo,
      onMoveProjectToGroup: props.handleMoveProjectToGroup,
      onRemoveProjectFromGroup: props.handleRemoveProjectFromGroup,
      onRemoveProject: props.handleRemoveProject,
      onCreateForRepo: props.handleCreateForRepo
    }),
    [
      settings,
      worktreeVisibilityDefaultsByHost,
      props.handleOpenRepoSettings,
      props.handleOpenWorktreeVisibility,
      props.handleCreateGroupFromRepo,
      props.handleMoveProjectToGroup,
      props.handleRemoveProjectFromGroup,
      props.handleRemoveProject,
      props.handleCreateForRepo
    ]
  )
}
