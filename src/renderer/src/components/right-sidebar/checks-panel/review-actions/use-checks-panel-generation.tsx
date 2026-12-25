import {
  hostedReviewBaseForGeneration,
  hostedReviewBaseNeedsExactRefSupport
} from '../../../../../../shared/source-control/hosted-review/hosted-review-refs'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorkspaceJiraIssueKey } from '../../../../../../shared/jira/jira-review-title'
import { useCallback } from 'react'
import type {
  PullRequestGenerationOutcome,
  PullRequestGenerationOptions
} from '../../hosted-review/creation/create-pull-request-dialog-field-model'
import { settlePullRequestGenerationRequest } from '../../hosted-review/creation/pull-request-generation-request-outcome'
import { useAppStore } from '@/store/index'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  generateRuntimePullRequestFields,
  cancelRuntimeGeneratePullRequestFields
} from '@/runtime/source-control/git/runtime-git-generation-client'
import type { RuntimeGeneratePullRequestFieldsOverrides } from '@/runtime/source-control/git/runtime-git-client-context'
import type { ChecksPanelReviewState } from '../review-state/use-checks-panel-review-state'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import {
  createRunningPullRequestGenerationRecord,
  markPullRequestGenerationTerminalSeedRestored,
  resolvePullRequestGenerationCancel,
  resolvePullRequestGenerationFailure,
  resolvePullRequestGenerationSuccess
} from '@/store/slices/hosted-review/generation/pull-request-generation'
import type {
  PullRequestFieldRevisions,
  PullRequestGenerationContext,
  PullRequestGenerationFields
} from '@/store/slices/hosted-review/generation/pull-request-generation-state'

type ChecksPanelGenerationInput = Pick<
  ChecksPanelReviewState,
  | 'activePullRequestGenerationKey'
  | 'activePullRequestGenerationRecord'
  | 'handleBranchChangedByPullRequestGeneration'
  | 'hostedReviewCreateProvider'
  | 'prCreationDefaults'
> &
  Pick<
    ChecksPanelControllerState,
    | 'activeWorktreeId'
    | 'activeWorktreePath'
    | 'allocatePullRequestGenerationRequestId'
    | 'branch'
    | 'ownerTarget'
    | 'prGenerationRecords'
    | 'repo'
    | 'setPullRequestGenerationRecord'
    | 'updatePullRequestGenerationRecord'
  >

export function useChecksPanelGeneration(model: ChecksPanelGenerationInput) {
  const {
    activePullRequestGenerationKey,
    activePullRequestGenerationRecord,
    activeWorktreeId,
    activeWorktreePath,
    allocatePullRequestGenerationRequestId,
    branch,
    handleBranchChangedByPullRequestGeneration,
    hostedReviewCreateProvider,
    ownerTarget,
    prCreationDefaults,
    prGenerationRecords,
    repo,
    setPullRequestGenerationRecord,
    updatePullRequestGenerationRecord
  } = model
  const handleGeneratePullRequestFieldsForActive = useCallback(
    async (
      fields: PullRequestGenerationFields,
      fieldRevisions: PullRequestFieldRevisions,
      overrides?: RuntimeGeneratePullRequestFieldsOverrides,
      options?: PullRequestGenerationOptions
    ): Promise<PullRequestGenerationOutcome | undefined> => {
      if (
        !repo ||
        !activePullRequestGenerationKey ||
        !activeWorktreePath ||
        !branch ||
        !ownerTarget
      ) {
        return undefined
      }
      const generationKey = activePullRequestGenerationKey
      if (
        useAppStore.getState().pullRequestGenerationRecords[generationKey]?.status === 'running'
      ) {
        return undefined
      }
      const requestId = allocatePullRequestGenerationRequestId()
      // Why one resolution: the result must land on this copy, not a same-path twin.
      const copy = activeWorktreeId ? resolveWorktreeGitCopyNow(activeWorktreeId) : null
      const context: PullRequestGenerationContext = {
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        connectionId: copy ? copy.connectionId : (getConnectionId(activeWorktreeId) ?? undefined),
        ownerHostId: copy?.hostId ?? null,
        jiraIssueKey:
          (hostedReviewCreateProvider === 'github' || hostedReviewCreateProvider === 'gitlab') &&
          activeWorktreeId
            ? getWorkspaceJiraIssueKey(
                useAppStore
                  .getState()
                  .getKnownWorktreeById(activeWorktreeId, getRepoExecutionHostId(repo))
              )
            : null,
        requestId,
        repoId: repo.id,
        branch,
        runtimeTarget: copy?.transport ?? ownerTarget
      }
      const seed = { ...fields }
      const previousRequiresPushBeforeCreate =
        useAppStore.getState().pullRequestGenerationRecords[generationKey]
          ?.requiresPushBeforeCreate === true
      // Persist generation through navigate-away, which unmounts the composer.
      const runningRecord = createRunningPullRequestGenerationRecord(
        context,
        seed,
        fieldRevisions,
        options?.autoSubmit
      )
      setPullRequestGenerationRecord(
        generationKey,
        previousRequiresPushBeforeCreate
          ? { ...runningRecord, requiresPushBeforeCreate: true }
          : runningRecord
      )

      const request = (async (): Promise<void> => {
        try {
          const result = await generateRuntimePullRequestFields(
            {
              // Route by the workspace owner captured at click time.
              target: context.runtimeTarget,
              prefs: useAppStore.getState().settings,
              repo,
              worktreeId: context.worktreeId,
              worktreePath: context.worktreePath,
              connectionId: context.connectionId
            },
            {
              base: hostedReviewBaseForGeneration(seed.base),
              title: seed.title,
              body: seed.body,
              draft: seed.draft,
              provider: hostedReviewCreateProvider,
              useTemplate:
                prCreationDefaults.useTemplate &&
                (hostedReviewCreateProvider !== 'bitbucket' ||
                  (options?.useTemplate ?? fieldRevisions.body === 0))
            },
            overrides
          )
          if (result.branchChangedByPreparation) {
            await handleBranchChangedByPullRequestGeneration(generationKey, context)
          }
          if (result.success) {
            useAppStore.getState().recordFeatureInteraction('ai-pr-generation')
          }
          updatePullRequestGenerationRecord(generationKey, (record) => {
            if (!result.success) {
              return resolvePullRequestGenerationFailure({
                record,
                requestId,
                canceled: result.canceled,
                error: result.canceled ? null : result.error
              })
            }
            return resolvePullRequestGenerationSuccess({
              record,
              requestId,
              result: {
                base: hostedReviewBaseNeedsExactRefSupport(seed.base)
                  ? seed.base
                  : result.fields.base.trim(),
                title: result.fields.title,
                body: result.fields.body,
                draft: result.fields.draft
              }
            })
          })
        } catch (error) {
          updatePullRequestGenerationRecord(generationKey, (record) =>
            resolvePullRequestGenerationFailure({
              record,
              requestId,
              error: readIpcErrorDetail(error) ?? 'Failed to generate pull request details'
            })
          )
        }
      })()
      return await settlePullRequestGenerationRequest(generationKey, requestId, request)
    },
    [
      activePullRequestGenerationKey,
      activeWorktreeId,
      activeWorktreePath,
      allocatePullRequestGenerationRequestId,
      branch,
      handleBranchChangedByPullRequestGeneration,
      hostedReviewCreateProvider,
      ownerTarget,
      prCreationDefaults.useTemplate,
      repo,
      setPullRequestGenerationRecord,
      updatePullRequestGenerationRecord
    ]
  )
  const handleCancelGeneratePullRequestFieldsForActive = useCallback((): void => {
    if (!activePullRequestGenerationKey) {
      return
    }
    const record = prGenerationRecords[activePullRequestGenerationKey]
    if (!record || record.status !== 'running') {
      return
    }
    const generationKey = activePullRequestGenerationKey
    updatePullRequestGenerationRecord(generationKey, (current) => {
      if (!current || current.context.requestId !== record.context.requestId) {
        return null
      }
      return resolvePullRequestGenerationCancel(current)
    })
    void cancelRuntimeGeneratePullRequestFields({
      // Cancel on the request owner even if focus moved to another worktree.
      target: record.context.runtimeTarget,
      worktreeId: record.context.worktreeId,
      worktreePath: record.context.worktreePath,
      connectionId: record.context.connectionId
    }).catch((error) => {
      updatePullRequestGenerationRecord(generationKey, (current) => {
        if (!current || current.context.requestId !== record.context.requestId) {
          return null
        }
        return {
          ...current,
          status: 'failed',
          error: readIpcErrorDetail(error) ?? 'Failed to stop pull request generation',
          hydrated: false
        }
      })
    })
  }, [activePullRequestGenerationKey, prGenerationRecords, updatePullRequestGenerationRecord])
  const handlePullRequestGenerationSeedRestored = useCallback((): void => {
    if (!activePullRequestGenerationKey || !activePullRequestGenerationRecord) {
      return
    }
    const requestId = activePullRequestGenerationRecord.context.requestId
    updatePullRequestGenerationRecord(activePullRequestGenerationKey, (record) =>
      markPullRequestGenerationTerminalSeedRestored({
        record,
        requestId
      })
    )
  }, [
    activePullRequestGenerationKey,
    activePullRequestGenerationRecord,
    updatePullRequestGenerationRecord
  ])
  return {
    handleGeneratePullRequestFieldsForActive,
    handleCancelGeneratePullRequestFieldsForActive,
    handlePullRequestGenerationSeedRestored
  }
}

export type ChecksPanelGenerationState = ReturnType<typeof useChecksPanelGeneration>
