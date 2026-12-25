import { SyncRequiresReviewError } from '@/lib/source-control/remote/source-control-remote-error'
import { useSourceControlScope } from '../panel/worktree-scope'
import { useCallback } from 'react'
import { useTaskFolderMemberReview } from '../panel/task-folder-member-review'
import { translate } from '@/i18n/i18n'
import { pullRequestTargetRepo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { SourceControlHostedReviewState } from './use-hosted-review-state'
import { createCreatePrIntentRunToken } from './create-pr-intent-flow'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import type { SourceControlCommitAction } from '../commit/use-commit-action'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type { SourceControlFileListing } from '../listing/use-file-listing'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import {
  createPrIntentRunIsCurrent,
  setCreatePrIntentNotice
} from '../panel/worktree-operation-store'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import { runCreatePrIntentBranchPrep } from './create-pr-intent-branch-prep'
import { runCreatePrIntentReviewStep } from './create-pr-intent-review-step'
import { createCreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { SourceControlCreatePrIntentCommitMessage } from './use-create-pr-intent-commit-message'
import type { SourceControlCreatePrIntentProbes } from './use-create-pr-intent-probes'
import type { SourceControlCreatePrIntentReview } from './use-create-pr-intent-review'
import type { SourceControlCreatePrIntentTarget } from './use-create-pr-intent-target'
import type { SourceControlHostedReviewProviderHint } from './use-hosted-review-provider-hint'
import { runWithFinally } from '@/lib/run-with-finally'

export type CreatePrIntentRunOptions = {
  // False when the click only offered a plain push; a rewritten branch then stops at the Force Push notice.
  allowForcePush?: boolean
}

export function useSourceControlCreatePrIntentRun({
  activeRepo,
  activeWorktreeId,
  branchName,
  createHostedReviewForCreatePrIntent,
  effectiveBaseRef,
  entries,
  initialHead,
  generateCommitMessageForCreatePrIntent,
  getCreatePrIntentOperationTarget,
  handleCommit,
  hostedReviewCreation,
  isExecutingBulk,
  bulkOperation,
  isGenerating,
  isRemoteOperationActive,
  operationStore,
  prGenerating,
  provisionalHostedReviewProvider,
  readHostedReviewCreationEligibilityForIntent,
  refreshBranchCompareForCreatePrIntent,
  refreshGitStatusForCreatePrIntent,
  remoteStatus,
  runRemoteAction,
  updateCommitDraft,
  worktreePath
}: {
  activeRepo: SourceControlWorktreeContext['activeRepo']
  activeWorktreeId: string | null
  branchName: string
  createHostedReviewForCreatePrIntent: SourceControlCreatePrIntentReview['createHostedReviewForCreatePrIntent']
  effectiveBaseRef: string | null
  entries: SourceControlWorktreeContext['entries']
  initialHead: SourceControlWorktreeContext['activeGitStatusHead']
  generateCommitMessageForCreatePrIntent: SourceControlCreatePrIntentCommitMessage['generateCommitMessageForCreatePrIntent']
  getCreatePrIntentOperationTarget: SourceControlCreatePrIntentTarget['getCreatePrIntentOperationTarget']
  handleCommit: SourceControlCommitAction['handleCommit']
  hostedReviewCreation: SourceControlHostedReviewState['hostedReviewCreation']
  isExecutingBulk: SourceControlFileListing['isExecutingBulk']
  isGenerating: boolean
  isRemoteOperationActive: boolean
  operationStore: SourceControlWorktreeOperationState['operationStore']
  prGenerating: boolean
  provisionalHostedReviewProvider: SourceControlHostedReviewProviderHint['provisionalHostedReviewProvider']
  readHostedReviewCreationEligibilityForIntent: SourceControlCreatePrIntentProbes['readHostedReviewCreationEligibilityForIntent']
  refreshBranchCompareForCreatePrIntent: SourceControlCreatePrIntentProbes['refreshBranchCompareForCreatePrIntent']
  refreshGitStatusForCreatePrIntent: SourceControlCreatePrIntentProbes['refreshGitStatusForCreatePrIntent']
  remoteStatus: SourceControlWorktreeContext['remoteStatus']
  runRemoteAction: SourceControlRemoteActionRunner['runRemoteAction']
  bulkOperation: SourceControlFileListing['bulkOperation']
  updateCommitDraft: SourceControlWorktreeOperationState['updateCommitDraft']
  worktreePath: string | null
}): { runCreatePrIntent: (options?: CreatePrIntentRunOptions) => Promise<void> } {
  const scope = useSourceControlScope()
  const memberReview = useTaskFolderMemberReview()
  const runCreatePrIntent = useCallback(
    async (options?: CreatePrIntentRunOptions): Promise<void> => {
      if (
        !activeRepo ||
        !activeWorktreeId ||
        !worktreePath ||
        !branchName ||
        isExecutingBulk ||
        isGenerating ||
        isRemoteOperationActive ||
        prGenerating
      ) {
        return
      }
      const { createPrIntentRun, isCommitting, isCreatingPr } = operationStore.getState()
      if (createPrIntentRun || isCommitting || isCreatingPr) {
        return
      }

      const token = createCreatePrIntentRunToken({
        repoId: activeRepo.id,
        worktreeId: activeWorktreeId,
        worktreePath,
        branch: branchName,
        // Preserve the UI provider so failed eligibility probes can synthesize the right host’s local prep steps.
        provider: provisionalHostedReviewProvider,
        // Pin the selected base across asynchronous commit/push steps.
        baseRef: effectiveBaseRef ?? null,
        targetRepo: pullRequestTargetRepo(hostedReviewCreation?.fork, activeRepo),
        // The run outlives navigation; its git answers stay on the copy it started from.
        pinnedCopy: resolveWorktreeGitCopyNow(activeWorktreeId, scope?.executionHostId)
      })
      const operationTarget = getCreatePrIntentOperationTarget(token)
      const snapshot = createCreatePrIntentRunSnapshot({
        memberProof:
          memberReview?.memberRootPath === operationTarget.worktreePath
            ? memberReview.capture?.()
            : undefined,
        initialEntries: entries,
        initialHead,
        initialUpstreamStatus: remoteStatus,
        operationTarget,
        refreshGitStatusForCreatePrIntent,
        runIsCurrent: () => createPrIntentRunIsCurrent(operationStore, token),
        bulkOperation,
        token
      })
      const setNotice = (notice: CreatePrIntentNotice | null): void =>
        setCreatePrIntentNotice(operationStore, notice)
      operationStore.setState({ createPrIntentRun: token })
      setNotice({
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.d37e68f61d',
          'Preparing branch for review…'
        )
      })

      await runWithFinally(
        async () => {
          try {
            const prepared = await runCreatePrIntentBranchPrep({
              generateCommitMessageForCreatePrIntent,
              handleCommit,
              operationStore,
              operationTarget,
              runRemoteAction,
              setCreatePrIntentNotice: setNotice,
              snapshot,
              token,
              updateCommitDraft
            })
            if (!prepared) {
              return
            }
            await runCreatePrIntentReviewStep({
              allowForcePush: options?.allowForcePush !== false,
              createHostedReviewForCreatePrIntent,
              operationTarget,
              readHostedReviewCreationEligibilityForIntent,
              refreshBranchCompareForCreatePrIntent,
              runRemoteAction,
              setCreatePrIntentNotice: setNotice,
              snapshot,
              token
            })
          } catch (error) {
            console.warn('[SourceControl] Create PR intent failed', error)
            if (!snapshot.abortIfStale()) {
              setNotice({
                tone: 'destructive',
                message:
                  error instanceof SyncRequiresReviewError
                    ? error.message
                    : translate(
                        'auto.components.right.sidebar.SourceControl.d7492cafce',
                        'Could not refresh Source Control. Retry Create PR.'
                      )
              })
            }
          }
        },
        () => {
          if (operationStore.getState().createPrIntentRun === token) {
            operationStore.setState({
              createPrIntentRun: null,
              ...(snapshot.wasAbortedByStaleTarget() ? { createPrIntentNotice: null } : {})
            })
          }
        }
      )
    },
    [
      activeRepo,
      activeWorktreeId,
      branchName,
      createHostedReviewForCreatePrIntent,
      effectiveBaseRef,
      entries,
      initialHead,
      generateCommitMessageForCreatePrIntent,
      getCreatePrIntentOperationTarget,
      handleCommit,
      hostedReviewCreation?.fork,
      isExecutingBulk,
      isGenerating,
      isRemoteOperationActive,
      memberReview,
      operationStore,
      prGenerating,
      readHostedReviewCreationEligibilityForIntent,
      refreshGitStatusForCreatePrIntent,
      refreshBranchCompareForCreatePrIntent,
      provisionalHostedReviewProvider,
      remoteStatus,
      runRemoteAction,
      scope?.executionHostId,
      bulkOperation,
      updateCommitDraft,
      worktreePath
    ]
  )

  return { runCreatePrIntent }
}
