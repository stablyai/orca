import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  blockRemovalForUnsavedFilesInAnyWindow,
  projectRemovalTargets
} from '../../workspace-actions/deletion/removal-unsaved-files'
import { deleteFolderWorkspaceUnlessUnsaved } from '../../workspace-actions/deletion/folder-workspace-delete'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { translate } from '@/i18n/i18n'
import {
  projectRemovalDestroysCloudVm,
  projectRemovalMayDestroyRecipeVm
} from '@/store/repos/recipe-vm-project-removal'
import {
  selectProjectGroupRemovalTargets,
  selectProjectGroupRemovalWorkspaces
} from '@/store/project-groups/project-group-removal-targets'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { failProjectGroupCreate } from './project-group-create-failure'
import { refreshFolderProjectGroup } from './project-group-folder-refresh'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'

type ProjectGroupNameDialogState =
  | { type: 'create-from-repo'; repo: Repo }
  // hostId is the group row's owner host, so the mutation is not routed to whichever host has focus.
  | {
      type: 'rename'
      groupId: string
      currentName: string
      hostId?: ExecutionHostId
    }

type ProjectGroupDeleteDialogState = {
  groupId: string
  groupName: string
  removeContainedProjects: boolean
  hostId?: ExecutionHostId
}

export type ProjectGroupDialogs = ReturnType<typeof useProjectGroupDialogs>

function reportProjectGroupDeleteFailures(result: {
  status: string
  failedProjectRemovals: readonly unknown[]
  requestedProjectIds: readonly unknown[]
}): void {
  // Why: a missing group is already the desired end state, so only a real delete failure warrants a toast.
  if (result.status === 'group-delete-failed') {
    toast.error(
      translate('auto.components.sidebar.WorktreeList.groupDeleteFailed', 'Failed to delete group'),
      {
        description: translate(
          'auto.components.sidebar.WorktreeList.groupDeleteFailedDesc',
          'Something went wrong while deleting the group. No projects were removed.'
        )
      }
    )
    return
  }
  if (result.status === 'deleted-group' && result.failedProjectRemovals.length > 0) {
    const requestedCount = result.requestedProjectIds.length
    toast.error(
      translate(
        'auto.components.sidebar.WorktreeList.b667b59632',
        'Some projects could not be removed from Orca'
      ),
      {
        description: translate(
          'auto.components.sidebar.WorktreeList.groupProjectsRemained',
          '{{remaining}} of {{count}} contained projects remained after deleting the group.',
          {
            remaining: result.failedProjectRemovals.length,
            count: requestedCount,
            defaultValue_one:
              '{{remaining}} of {{count}} contained project remained after deleting the group.'
          }
        )
      }
    )
  }
}

const GROUP_DELETE_FAILED = {
  status: 'group-delete-failed',
  failedProjectRemovals: [],
  requestedProjectIds: []
}

/** Deleting the group only drops their rows; each workspace's own delete also stops its terminals and agents. Null when refused, with the reason shown. */
async function deleteGroupWorkspaces(
  { groupId, groupName }: ProjectGroupDeleteDialogState,
  workspaces: readonly { id: string; hostId: ExecutionHostId }[]
): Promise<boolean | null> {
  const getState = useAppStore.getState
  const targets = workspaces.map(({ id, hostId }) => ({ id: folderWorkspaceKey(id), hostId }))
  // Checked together first, so none is gone when another is refused.
  if (
    targets.length > 0 &&
    (await blockRemovalForUnsavedFilesInAnyWindow(getState, targets, groupName))
  ) {
    return null
  }
  for (const { id, hostId } of workspaces) {
    const deleted = await deleteFolderWorkspaceUnlessUnsaved(getState, id, hostId, {
      deletingGroupId: groupId
    })
    if (!deleted) {
      return deleted
    }
  }
  return true
}

export function useProjectGroupDialogs(args: {
  repos: readonly Repo[]
  repoMap: Map<string, Repo>
  projectGroups: readonly ProjectGroup[]
}) {
  const { repos, repoMap, projectGroups } = args
  const moveProjectToGroup = appStoreActions.moveProjectToGroup
  const createProjectGroup = appStoreActions.createProjectGroup
  const updateProjectGroup = appStoreActions.updateProjectGroup
  const deleteProjectGroupWithContainedProjects =
    appStoreActions.deleteProjectGroupWithContainedProjects
  const refreshingGroupIds = useRef(new Set<string>())
  const [nameDialog, setNameDialog] = useState<ProjectGroupNameDialogState | null>(null)
  const [deleteDialog, setDeleteDialog] = useState<ProjectGroupDeleteDialogState | null>(null)

  const handleCreateGroupFromRepo = useCallback((repo: Repo) => {
    setNameDialog({ type: 'create-from-repo', repo })
  }, [])

  const handleMoveProjectToGroup = useCallback(
    (repo: Repo, groupId: string) => {
      if (repo.projectGroupId === groupId) {
        return
      }
      void moveProjectToGroup(repo, groupId)
    },
    [moveProjectToGroup]
  )

  const handleRemoveProjectFromGroup = useCallback(
    (repo: Repo) => {
      void moveProjectToGroup(repo, null)
    },
    [moveProjectToGroup]
  )

  const handleRefreshProjectGroup = useCallback(
    async (group: ProjectGroup): Promise<void> => {
      if (refreshingGroupIds.current.has(group.id)) {
        return
      }
      refreshingGroupIds.current.add(group.id)
      // Why: scans of large folders can take seconds; show progress so repeat clicks aren't silently ignored.
      const loadingToastId = toast.loading(
        translate(
          'auto.components.sidebar.WorktreeList.projectGroupRefreshing',
          'Refreshing {{group}}…',
          { group: group.name }
        )
      )
      await runWithFinally(
        async () => {
          try {
            await refreshFolderProjectGroup(group, {
              getRepos: () => useAppStore.getState().repos,
              getProjectGroups: () => useAppStore.getState().projectGroups,
              scanNestedRepos: useAppStore.getState().scanNestedRepos,
              importNestedRepos: useAppStore.getState().importNestedRepos,
              moveProjectToGroup
            })
          } catch (error) {
            console.error('Failed to refresh project group:', error)
            toast.error(
              translate(
                'auto.components.sidebar.WorktreeList.projectGroupRefreshScanFailed',
                'Could not scan this project group'
              ),
              { description: errorMessage(error) }
            )
          }
        },
        () => {
          toast.dismiss(loadingToastId)
          refreshingGroupIds.current.delete(group.id)
        }
      )
    },
    [moveProjectToGroup]
  )

  const handleRenameProjectGroup = useCallback(
    (groupId: string, currentName: string, hostId?: ExecutionHostId) => {
      setNameDialog({ type: 'rename', groupId, currentName, hostId })
    },
    []
  )

  const handleSubmitProjectGroupName = useCallback(
    async (name: string) => {
      if (!nameDialog) {
        return
      }
      if (nameDialog.type === 'create-from-repo') {
        const group = await createProjectGroup(name, getRepoExecutionHostId(nameDialog.repo))
        if (!group) {
          failProjectGroupCreate()
        }
        await moveProjectToGroup(nameDialog.repo, group.id)
        return
      }
      const renamed = await updateProjectGroup(
        nameDialog.groupId,
        { name },
        { hostId: nameDialog.hostId }
      )
      if (!renamed) {
        toast.error(
          translate(
            'auto.components.sidebar.WorktreeList.groupRenameFailed',
            'Failed to rename group'
          ),
          {
            description: translate(
              'auto.components.sidebar.WorktreeList.groupRenameFailedDesc',
              // Why: a falsy result also covers RPC timeout/disconnect, so the copy must not assert the host refused.
              "Orca could not confirm the new name with the group's host. Recheck the group after reconnecting."
            )
          }
        )
      }
    },
    [createProjectGroup, moveProjectToGroup, nameDialog, updateProjectGroup]
  )

  const deleteTargets = useMemo(() => {
    if (!deleteDialog) {
      return null
    }
    return selectProjectGroupRemovalTargets(
      projectGroups,
      repos,
      deleteDialog.groupId,
      deleteDialog.hostId
    )
  }, [deleteDialog, projectGroups, repos])
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const deleteWorkspaces = useMemo(
    () =>
      deleteTargets
        ? selectProjectGroupRemovalWorkspaces(
            projectGroups,
            folderWorkspaces,
            deleteTargets,
            deleteDialog?.hostId
          )
        : [],
    [deleteDialog, deleteTargets, folderWorkspaces, projectGroups]
  )
  const deleteProjectCount = deleteTargets?.projectIds.length ?? 0
  const deleteProjectNames = useMemo(
    () =>
      (deleteTargets?.projectIds ?? []).map(
        (projectId) => repoMap.get(projectId)?.displayName ?? projectId
      ),
    [deleteTargets, repoMap]
  )
  const removeContainedProjects =
    deleteProjectCount > 0 && deleteDialog?.removeContainedProjects === true
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const detectedWorktreesByRepo = useAppStore((s) => selectDetectedWorktreesByRepo(s))
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  // Removing a project can destroy its recipe VM, where "folders are not deleted" would be false.
  const destroyableVms = useAppStoreKey('destroyableVms')
  const { deleteTouchesRecipeVm, deleteCloudVmProjectNames } = useMemo(() => {
    const members = new Set(deleteTargets?.projects.map(({ id, hostId }) => `${hostId} ${id}`))
    const removed = repos
      .map((repo) => ({ repo, hostId: getRepoExecutionHostId(repo) }))
      .filter(({ repo, hostId }) => members.has(`${hostId} ${repo.id}`))
    const onCloudVm = removed.filter(({ repo, hostId }) =>
      projectRemovalDestroysCloudVm(
        { runtimeEnvironments, destroyableVms },
        repo.connectionId,
        hostId
      )
    )
    return {
      deleteTouchesRecipeVm: removed.some(
        (row) =>
          !onCloudVm.includes(row) &&
          projectRemovalMayDestroyRecipeVm(
            { runtimeEnvironments, worktreesByRepo },
            row.repo,
            row.hostId
          )
      ),
      deleteCloudVmProjectNames: [...new Set(onCloudVm.map(({ repo }) => repo.displayName))]
    }
  }, [deleteTargets, destroyableVms, repos, runtimeEnvironments, worktreesByRepo])
  const deleteUnsavedTargets = useMemo(
    () =>
      removeContainedProjects && deleteTargets
        ? projectRemovalTargets(
            { worktreesByRepo, detectedWorktreesByRepo },
            deleteTargets.projects.map((project) => ({
              repoId: project.id,
              hostId: project.hostId
            }))
          )
        : [],
    [deleteTargets, detectedWorktreesByRepo, removeContainedProjects, worktreesByRepo]
  )

  const handleDeleteProjectGroup = useCallback(
    (groupId: string, groupName: string, hostId?: ExecutionHostId) => {
      setDeleteDialog({ groupId, groupName, removeContainedProjects: false, hostId })
    },
    []
  )

  const handleConfirmDeleteProjectGroup = useCallback(async () => {
    if (!deleteDialog) {
      return
    }
    const confirmedDiscards = confirmUnsavedDiscard(useAppStore.getState, deleteUnsavedTargets)
    await runWithFinally(
      async () => {
        const deleted = await deleteGroupWorkspaces(deleteDialog, deleteWorkspaces)
        if (deleted === null) {
          return
        }
        reportProjectGroupDeleteFailures(
          deleted
            ? await deleteProjectGroupWithContainedProjects(deleteDialog.groupId, {
                removeContainedProjects,
                hostId: deleteDialog.hostId,
                confirmedDiscards
              })
            : GROUP_DELETE_FAILED
        )
      },
      // Why: deleting contained projects can unmount this dialog before its close handler runs, so the parent owns cleanup.
      () => setDeleteDialog(null)
    )
  }, [
    deleteProjectGroupWithContainedProjects,
    removeContainedProjects,
    deleteDialog,
    deleteUnsavedTargets,
    deleteWorkspaces
  ])

  return {
    nameDialog,
    setNameDialog,
    deleteDialog,
    setDeleteDialog,
    deleteProjectCount,
    deleteProjectNames,
    deleteTouchesRecipeVm,
    deleteCloudVmProjectNames,
    removeContainedProjects,
    deleteUnsavedTargets,
    handleCreateGroupFromRepo,
    handleMoveProjectToGroup,
    handleRemoveProjectFromGroup,
    handleRefreshProjectGroup,
    handleRenameProjectGroup,
    handleSubmitProjectGroupName,
    handleDeleteProjectGroup,
    handleConfirmDeleteProjectGroup
  }
}
