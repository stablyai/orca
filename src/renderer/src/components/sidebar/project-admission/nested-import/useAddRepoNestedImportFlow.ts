import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useAppStore } from '@/store/index'
import { joinAddedProjectToGroup } from '@/store/project-groups/join-added-project-group'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '#shared/execution-host/execution-host'
import { getSelectedNestedRepoPathsInScanOrder } from '@/lib/workspace/creation/nested-repo-selected-paths'
import {
  buildNestedRepoImportActionTelemetry,
  buildNestedRepoImportResultTelemetry,
  shouldEmitNestedRepoImportSubmitTelemetry,
  type NestedRepoTelemetryRuntimeKind
} from '#shared/telemetry/nested-repo-telemetry'
import type { AddRepoExistingWorkspaceSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type {
  NestedRepoScanResult,
  ProjectGroupImportResult
} from '#shared/project/groups/project-group-types'
import { errorMessage } from '#shared/errors/error-message'
import type { WorktreeFetchOptions } from '@/store/slices/worktrees/listing/worktree-fetch-options'
import type { RepoSlice } from '@/store/repos/repo-state'
import { worktreeRefreshOptions } from '../host-selection/add-repo-runtime-owner'
import { completeNestedFolderOpen } from './complete-nested-folder-open'
import {
  toastNoNestedRepositoriesImported,
  toastSomeNestedRepositoriesFailed
} from './nested-import-result-toasts'
import { defaultProjectGroupNameForPath } from '../dialog/add-repo-dialog-types'
import type { CompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import type { NestedProjectReporter } from './useAddRepoNestedReviewState'
import { reportAfterGitRepoReady } from './report-after-git-repo-ready'
import { runWithFinally } from '@/lib/run-with-finally'
import type { FolderHandoff } from '../host-selection/use-add-repo-hosted-controller'

export function useAddRepoNestedImportFlow({
  nestedAttemptId,
  nestedScan,
  nestedSelectedPaths,
  nestedRuntimeKind,
  nestedConnectionId,
  nestedGroupName,
  nestedImportScanId,
  nestedRuntimeEnvironmentId,
  activeRuntimeEnvironmentId,
  closeModal,
  folderHandoff,
  fetchWorktrees,
  importNestedRepos,
  getNestedRepoRuntimeKind,
  onGitRepoReady,
  projectGroupId,
  setIsAdding,
  takeNestedProjectReporter
}: {
  nestedAttemptId: string | null
  nestedScan: NestedRepoScanResult | null
  nestedSelectedPaths: Set<string>
  nestedRuntimeKind: NestedRepoTelemetryRuntimeKind | null
  nestedConnectionId: string | null
  nestedGroupName: string
  nestedImportScanId: string | null
  nestedRuntimeEnvironmentId: string | null
  activeRuntimeEnvironmentId: string | null | undefined
  folderHandoff?: FolderHandoff
  closeModal: () => void
  fetchWorktrees: (repoId: string, options?: WorktreeFetchOptions) => Promise<unknown>
  importNestedRepos: RepoSlice['importNestedRepos']
  getNestedRepoRuntimeKind: (connectionId: string | null) => NestedRepoTelemetryRuntimeKind
  onGitRepoReady: CompleteGitRepoAdd
  projectGroupId?: string
  setIsAdding: (isAdding: boolean) => void
  takeNestedProjectReporter: () => NestedProjectReporter | null
}): {
  handleImportNestedRepos: (mode: 'project' | 'group' | 'separate') => Promise<void>
  handleOpenNestedRootFolder: () => Promise<void>
  resetNestedImportFlow: () => void
  trackNestedBackAction: () => void
} {
  const nestedImportGenRef = useRef(0)
  const resetNestedImportFlow = useCallback((): void => {
    nestedImportGenRef.current++
  }, [])
  const trackNestedBackAction = useCallback((): void => {
    if (!nestedScan || !nestedAttemptId) {
      return
    }
    track(
      'add_repo_nested_import_action',
      buildNestedRepoImportActionTelemetry({
        attemptId: nestedAttemptId,
        surface: 'sidebar',
        runtimeKind: nestedRuntimeKind ?? getNestedRepoRuntimeKind(nestedConnectionId),
        action: 'back',
        foundCount: nestedScan.repos.length,
        selectedCount: nestedSelectedPaths.size
      })
    )
  }, [
    getNestedRepoRuntimeKind,
    nestedAttemptId,
    nestedConnectionId,
    nestedRuntimeKind,
    nestedScan,
    nestedSelectedPaths.size
  ])

  const handleImportNestedRepos = useCallback(
    async (mode: 'project' | 'group' | 'separate'): Promise<void> => {
      const attemptId = nestedAttemptId
      if (
        !nestedScan ||
        !attemptId ||
        !shouldEmitNestedRepoImportSubmitTelemetry({
          attemptId,
          selectedCount: nestedSelectedPaths.size
        })
      ) {
        return
      }
      const foundCount = nestedScan.repos.length
      const selectedCount = nestedSelectedPaths.size
      const runtimeKind = nestedRuntimeKind ?? getNestedRepoRuntimeKind(nestedConnectionId)
      const gen = ++nestedImportGenRef.current
      setIsAdding(true)
      const action =
        mode === 'project'
          ? 'import_project'
          : mode === 'group'
            ? 'import_group'
            : 'import_separate'
      track(
        'add_repo_nested_import_action',
        buildNestedRepoImportActionTelemetry({
          attemptId,
          surface: 'sidebar',
          runtimeKind,
          action,
          foundCount,
          selectedCount
        })
      )
      let resultTracked = false
      const trackImportResult = (result: ProjectGroupImportResult | null): void => {
        track(
          'add_repo_nested_import_result',
          buildNestedRepoImportResultTelemetry({
            attemptId,
            surface: 'sidebar',
            runtimeKind,
            mode,
            foundCount,
            selectedCount,
            result
          })
        )
      }
      await runWithFinally(
        async () => {
          try {
            const result = await importNestedRepos({
              parentPath: nestedScan.selectedPath,
              groupName: nestedGroupName,
              projectPaths: getSelectedNestedRepoPathsInScanOrder(nestedScan, nestedSelectedPaths),
              ...(nestedConnectionId ? { connectionId: nestedConnectionId } : {}),
              ...(nestedImportScanId ? { scanId: nestedImportScanId } : {}),
              runtimeEnvironmentId: nestedRuntimeEnvironmentId,
              mode
            })
            trackImportResult(result)
            resultTracked = true
            if (!result) {
              return
            }
            const importedRepoIds = result.projects
              .map((entry) => entry.projectId)
              .filter((projectId): projectId is string => typeof projectId === 'string')
            const firstRepoId = importedRepoIds[0]
            if (!firstRepoId) {
              if (gen === nestedImportGenRef.current) {
                toastNoNestedRepositoriesImported(
                  result.projects.find((entry) => entry.status === 'failed')
                )
              }
              return
            }
            const owner = worktreeRefreshOptions(nestedRuntimeEnvironmentId, nestedConnectionId)
            for (const projectId of importedRepoIds) {
              const added = useAppStore
                .getState()
                .repos.find(
                  (repo) =>
                    repo.id === projectId &&
                    getRepoExecutionHostId(repo) === owner.executionHostId &&
                    getRepoSshConnectionId(repo) === nestedConnectionId
                )
              if (added) {
                await joinAddedProjectToGroup(useAppStore.getState, added, projectGroupId)
              }
              await fetchWorktrees(projectId, owner)
            }
            if (gen !== nestedImportGenRef.current) {
              return
            }
            if (result.failedCount > 0) {
              toastSomeNestedRepositoriesFailed(result.failedCount)
            }
            const repo = useAppStore.getState().repos.find((entry) => entry.id === firstRepoId)
            if (repo && mode === 'project') {
              const reporter = takeNestedProjectReporter()
              closeModal()
              reporter?.({ repo })
              await folderHandoff?.onProjectAdded(repo.id, owner.executionHostId)
            } else if (repo) {
              const source: AddRepoExistingWorkspaceSource = nestedConnectionId
                ? 'ssh_remote_path'
                : activeRuntimeEnvironmentId?.trim()
                  ? 'runtime_server_path'
                  : 'local_folder_picker'
              // Why: the close inside onGitRepoReady resets review, so take the reporter first and
              // report after, letting the move open once the dialog closed, as for a plain repo add.
              await reportAfterGitRepoReady(
                takeNestedProjectReporter(),
                () =>
                  onGitRepoReady(
                    repo.id,
                    source,
                    owner.executionHostId,
                    mode === 'group' && result.group
                      ? { importedProjectGroupId: result.group.id }
                      : undefined
                  ),
                // Every imported repo starts checked, so a new group is not split across hosts.
                { repo, imported: importedRepoIds.map((id) => ({ kind: 'repo', id })) }
              )
            }
          } catch (err) {
            if (gen === nestedImportGenRef.current) {
              toast.error(errorMessage(err))
            }
          }
        },
        () => {
          if (!resultTracked) {
            trackImportResult(null)
          }
          if (gen === nestedImportGenRef.current) {
            setIsAdding(false)
          }
        }
      )
    },
    [
      activeRuntimeEnvironmentId,
      closeModal,
      fetchWorktrees,
      folderHandoff,
      importNestedRepos,
      nestedAttemptId,
      nestedConnectionId,
      nestedGroupName,
      nestedImportScanId,
      nestedRuntimeEnvironmentId,
      nestedRuntimeKind,
      nestedScan,
      nestedSelectedPaths,
      getNestedRepoRuntimeKind,
      onGitRepoReady,
      projectGroupId,
      setIsAdding,
      takeNestedProjectReporter
    ]
  )
  const handleOpenNestedRootFolder = useCallback(() => {
    if (!nestedScan) {
      return Promise.resolve()
    }
    // Only edited names override host defaults, such as an SSH label for its home directory.
    const enteredName = nestedGroupName.trim()
    const displayName =
      enteredName && enteredName !== defaultProjectGroupNameForPath(nestedScan.selectedPath)
        ? enteredName
        : undefined
    return completeNestedFolderOpen({
      scan: nestedScan,
      generation: ++nestedImportGenRef.current,
      currentGeneration: () => nestedImportGenRef.current,
      attemptId: nestedAttemptId,
      runtimeKind: nestedRuntimeKind,
      connectionId: nestedConnectionId,
      selectedCount: nestedSelectedPaths.size,
      getRuntimeKind: getNestedRepoRuntimeKind,
      owner: nestedRuntimeEnvironmentId,
      ...(displayName ? { displayName } : {}),
      closeModal,
      projectGroupId,
      folderHandoff,
      reportProject: (repo) => takeNestedProjectReporter()?.({ repo }),
      setIsAdding
    })
  }, [
    closeModal,
    folderHandoff,
    getNestedRepoRuntimeKind,
    nestedAttemptId,
    nestedConnectionId,
    nestedGroupName,
    nestedRuntimeKind,
    nestedRuntimeEnvironmentId,
    nestedScan,
    nestedSelectedPaths.size,
    projectGroupId,
    setIsAdding,
    takeNestedProjectReporter
  ])
  return {
    handleImportNestedRepos,
    handleOpenNestedRootFolder,
    resetNestedImportFlow,
    trackNestedBackAction
  }
}
