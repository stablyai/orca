import { useMemo } from 'react'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceWorktreeHostId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isProjectsHiddenHost } from '../../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { ProjectGroupSettingsEntry } from '../repository/hooks/use-supported-group-hook-settings'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'
import {
  buildSettingsProjectTree,
  collectFolderActivityByGroupId,
  collectRepoLastActivityAt,
  type SettingsProjectTreeNode
} from './settings-project-tree'

const readAppStoreState = () => useAppStore.getState()

export function useSettingsProjectTree(args: {
  repoSections: readonly SettingsProjectNavSection[]
  repos: readonly Repo[]
  hookSettingsGroups: readonly ProjectGroupSettingsEntry[]
}): readonly SettingsProjectTreeNode[] {
  const rawProjectGroups = useAppStoreKey('projectGroups')
  const projectGroups = useMemo(
    () => rawProjectGroups.filter((group) => !isProjectsHiddenHost(getRepoExecutionHostId(group))),
    [rawProjectGroups]
  )
  const projectOrderBy = useAppStoreKey('projectOrderBy')
  // Capture numeric activity timestamps by value once per Settings visit in Recent mode:
  // worktreeActivityStamps.table is mutated in place, so holding the slot object would drift on later rebuilds.
  const activity = useMemo(() => {
    if (projectOrderBy !== 'recent') {
      return undefined
    }
    const state = readAppStoreState()
    return {
      repoLastActivityAt: collectRepoLastActivityAt(
        state.repos,
        selectWorktreesByRepo(state),
        state.worktreeActivityStamps
      ),
      folderActivityByGroupId: collectFolderActivityByGroupId(
        selectFolderWorkspaces(state).filter(
          (folder) => !isProjectsHiddenHost(getFolderWorkspaceWorktreeHostId(folder))
        ),
        state.folderActivityStamps
      )
    }
  }, [projectOrderBy])
  // Memoize tree derivation on catalog/group inputs so typing in Settings search never rebuilds it.
  return useMemo(
    () =>
      buildSettingsProjectTree({
        repoSections: args.repoSections,
        repos: args.repos,
        projectGroups,
        hookSettingsGroups: args.hookSettingsGroups,
        projectOrderBy,
        ...activity
      }),
    [
      args.hookSettingsGroups,
      args.repoSections,
      args.repos,
      projectGroups,
      projectOrderBy,
      activity
    ]
  )
}
