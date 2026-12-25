import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { projectRemovalTargets } from '../../workspace-actions/deletion/removal-unsaved-files'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { translate } from '@/i18n/i18n'
import { selectProjectGroupRemovalTargets } from '@/store/project-groups/project-group-removal-targets'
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

export type ProjectGroupDialog =
  | { type: 'create-from-repo'; repo: Repo }
  // hostId is the group row's owner host, so the mutation is not routed to whichever host has focus.
  | {
      type: 'rename'
      groupId: string
      currentName: string
      hostId?: ExecutionHostId
    }
  | {
      type: 'delete'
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

export function useProjectGroupDialogs() {
  const moveProjectToGroup = appStoreActions.moveProjectToGroup
  const refreshingGroupIds = useRef(new Set<string>())
  const [dialog, setDialog] = useState<ProjectGroupDialog | null>(null)

  const handleCreateGroupFromRepo = useCallback((repo: Repo) => {
    setDialog({ type: 'create-from-repo', repo })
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
      setDialog({ type: 'rename', groupId, currentName, hostId })
    },
    []
  )

  const handleDeleteProjectGroup = useCallback(
    (groupId: string, groupName: string, hostId?: ExecutionHostId) => {
      setDialog({ type: 'delete', groupId, groupName, removeContainedProjects: false, hostId })
    },
    []
  )

  return {
    dialog,
    setDialog,
    handleCreateGroupFromRepo,
    handleMoveProjectToGroup,
    handleRemoveProjectFromGroup,
    handleRefreshProjectGroup,
    handleRenameProjectGroup,
    handleDeleteProjectGroup
  }
}

export function useProjectGroupForm(
  dialog: ProjectGroupDialog | null,
  setDialog: (dialog: ProjectGroupDialog | null) => void
) {
  const nameDialog = dialog?.type === 'delete' ? null : dialog
  const deleteDialog = dialog?.type === 'delete' ? dialog : null
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const {
    createProjectGroup,
    moveProjectToGroup,
    updateProjectGroup,
    deleteProjectGroupWithContainedProjects
  } = appStoreActions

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
  const deleteProjectCount = deleteTargets?.projectIds.length ?? 0
  const deleteProjectNames = useMemo(
    () =>
      (deleteTargets?.projects ?? []).map(
        ({ id, hostId }) =>
          getIndexedReposById(repos, id).find((repo) => getRepoExecutionHostId(repo) === hostId)
            ?.displayName ?? id
      ),
    [deleteTargets, repos]
  )
  const removeContainedProjects =
    deleteProjectCount > 0 && deleteDialog?.removeContainedProjects === true
  const worktreesByRepo = useAppStore((s) =>
    removeContainedProjects ? selectWorktreesByRepo(s) : null
  )
  const detectedWorktreesByRepo = useAppStore((s) =>
    removeContainedProjects ? selectDetectedWorktreesByRepo(s) : null
  )
  const deleteUnsavedTargets = useMemo(
    () =>
      worktreesByRepo && detectedWorktreesByRepo && deleteTargets
        ? projectRemovalTargets(
            { worktreesByRepo, detectedWorktreesByRepo },
            deleteTargets.projects.map((project) => ({
              repoId: project.id,
              hostId: project.hostId
            }))
          )
        : [],
    [deleteTargets, detectedWorktreesByRepo, worktreesByRepo]
  )

  const handleConfirmDeleteProjectGroup = useCallback(async () => {
    if (!deleteDialog) {
      return
    }
    const confirmedDiscards = confirmUnsavedDiscard(useAppStore.getState, deleteUnsavedTargets)
    await runWithFinally(
      async () => {
        reportProjectGroupDeleteFailures(
          await deleteProjectGroupWithContainedProjects(deleteDialog.groupId, {
            removeContainedProjects,
            hostId: deleteDialog.hostId,
            confirmedDiscards
          })
        )
      },
      // Why: deleting contained projects can unmount this dialog before its close handler runs, so the parent owns cleanup.
      () => setDialog(null)
    )
  }, [
    deleteProjectGroupWithContainedProjects,
    setDialog,
    removeContainedProjects,
    deleteDialog,
    deleteUnsavedTargets
  ])

  return {
    nameDialog,
    deleteDialog,
    deleteProjectCount,
    deleteProjectNames,
    removeContainedProjects,
    deleteUnsavedTargets,
    handleSubmitProjectGroupName,
    handleConfirmDeleteProjectGroup
  }
}
