import type { Dispatch, SetStateAction } from 'react'
import type { AddRepoExistingWorkspaceSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { ProjectGroupImportResult } from '#shared/project/groups/project-group-types'
import type { WorktreeFetchOptions } from '@/store/slices/worktrees/listing/worktree-fetch-options'
import { useAddRepoNestedImportFlow } from './useAddRepoNestedImportFlow'
import { useAddRepoNestedReviewState } from './useAddRepoNestedReviewState'
import type { AddRepoDialogStep } from '../dialog/add-repo-dialog-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderHandoff } from '../host-selection/use-add-repo-hosted-controller'

export function useAddRepoNestedReviewController({
  activeRuntimeEnvironmentId,
  cancelNestedRepoScan,
  closeModal,
  folderHandoff,
  fetchWorktrees,
  importNestedRepos,
  onGitRepoReady,
  projectGroupId,
  setIsAdding,
  setStep,
  reviewRuntimeEnvironmentId
}: {
  activeRuntimeEnvironmentId: string | null | undefined
  reviewRuntimeEnvironmentId: string | null | undefined
  cancelNestedRepoScan: (
    scanId: string,
    options: { runtimeEnvironmentId: string | null }
  ) => Promise<unknown>
  folderHandoff?: FolderHandoff
  closeModal: () => void
  fetchWorktrees: (repoId: string, options?: WorktreeFetchOptions) => Promise<unknown>
  importNestedRepos: (args: {
    parentPath: string
    groupName: string
    projectPaths: string[]
    connectionId?: string
    scanId?: string
    runtimeEnvironmentId: string | null
    mode: 'project' | 'group' | 'separate'
  }) => Promise<ProjectGroupImportResult | null>
  onGitRepoReady: (
    repoId: string,
    source: AddRepoExistingWorkspaceSource,
    executionHostId?: ExecutionHostId
  ) => Promise<void>
  projectGroupId?: string
  setIsAdding: (isAdding: boolean) => void
  setStep: Dispatch<SetStateAction<AddRepoDialogStep>>
}): ReturnType<typeof useAddRepoNestedReviewState> &
  Pick<
    ReturnType<typeof useAddRepoNestedImportFlow>,
    | 'handleImportNestedRepos'
    | 'handleOpenNestedRootFolder'
    | 'resetNestedImportFlow'
    | 'trackNestedBackAction'
  > {
  const review = useAddRepoNestedReviewState({
    activeRuntimeEnvironmentId: reviewRuntimeEnvironmentId,
    cancelNestedRepoScan,
    setStep
  })
  const imports = useAddRepoNestedImportFlow({
    activeRuntimeEnvironmentId,
    closeModal,
    folderHandoff,
    fetchWorktrees,
    importNestedRepos,
    onGitRepoReady,
    projectGroupId,
    setIsAdding,
    nestedAttemptId: review.nestedAttemptId,
    nestedScan: review.nestedScan,
    nestedSelectedPaths: review.nestedSelectedPaths,
    nestedRuntimeKind: review.nestedRuntimeKind,
    nestedConnectionId: review.nestedConnectionId,
    nestedGroupName: review.nestedGroupName,
    nestedImportScanId: review.nestedImportScanId,
    nestedRuntimeEnvironmentId: review.nestedRuntimeEnvironmentId,
    getNestedRepoRuntimeKind: review.getNestedRepoRuntimeKind,
    takeNestedProjectReporter: review.takeNestedProjectReporter
  })
  return { ...review, ...imports }
}
