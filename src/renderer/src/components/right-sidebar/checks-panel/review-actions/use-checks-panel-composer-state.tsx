import { useCallback, useEffect } from 'react'
import { useCreatePullRequestDialogFields } from '../../hosted-review/creation/useCreatePullRequestDialogFields'
import { useHostedReviewStackParent } from '../../hosted-review/provider-actions/useHostedReviewStackParent'
import { shouldHydratePullRequestGenerationResult } from '@/store/slices/hosted-review/generation/pull-request-generation'
import {
  checksPanelAsyncResultKey,
  checksPanelHostedReviewAsyncResultKey,
  shouldCommitChecksPanelAsyncResult
} from '../refresh/checks-panel-async-result-key'
import type { ChecksPanelContextState } from '../review-state/use-checks-panel-context-state'
import type { ChecksPanelReviewState } from '../review-state/use-checks-panel-review-state'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelGenerationState } from './use-checks-panel-generation'
import {
  checksPanelReviewStableKey,
  clearPendingPRCommentAiAck
} from '../comments/pr-comments-ai-launch-ack'

type ChecksPanelComposerStateInput = Pick<
  ChecksPanelContextState,
  'activeGitLabReview' | 'hostedReviewCacheKey' | 'pr' | 'prCacheKey' | 'prNumber'
> &
  Pick<
    ChecksPanelReviewState,
    | 'activePullRequestGenerationKey'
    | 'activePullRequestGenerationRecord'
    | 'activePullRequestGenerationSeedRestoreKey'
    | 'createComposerOpen'
    | 'hostedReviewCreateProvider'
    | 'hostedReviewCreation'
    | 'prCreationDefaults'
    | 'sourceControlAiActionsVisible'
  > &
  Pick<
    ChecksPanelControllerState,
    | 'activeWorktree'
    | 'activeWorktreeId'
    | 'activeWorktreePath'
    | 'agentComposerState'
    | 'asyncResultKeyRef'
    | 'branch'
    | 'fetchHostedReviewForBranch'
    | 'isCreatingPr'
    | 'repo'
    | 'setAgentComposerState'
    | 'setCreatePrError'
    | 'ownerSettings'
    | 'ownerTarget'
    | 'pendingCommentResolutionRef'
    | 'claimedCommentResolutionRef'
    | 'commentResolutionLaunchAcceptedRef'
    | 'updatePullRequestGenerationRecord'
  > &
  Pick<
    ChecksPanelGenerationState,
    | 'handleCancelGeneratePullRequestFieldsForActive'
    | 'handleGeneratePullRequestFieldsForActive'
    | 'handlePullRequestGenerationSeedRestored'
  >

export function useChecksPanelComposerState(model: ChecksPanelComposerStateInput) {
  const {
    activeGitLabReview,
    activePullRequestGenerationKey,
    activePullRequestGenerationRecord,
    activePullRequestGenerationSeedRestoreKey,
    activeWorktreeId,
    activeWorktree,
    activeWorktreePath,
    agentComposerState,
    asyncResultKeyRef,
    branch,
    createComposerOpen,
    fetchHostedReviewForBranch,
    handleCancelGeneratePullRequestFieldsForActive,
    handleGeneratePullRequestFieldsForActive,
    handlePullRequestGenerationSeedRestored,
    hostedReviewCacheKey,
    hostedReviewCreateProvider,
    hostedReviewCreation,
    isCreatingPr,
    pr,
    prCacheKey,
    prCreationDefaults,
    prNumber,
    repo,
    setAgentComposerState,
    setCreatePrError,
    sourceControlAiActionsVisible,
    ownerSettings,
    ownerTarget,
    pendingCommentResolutionRef,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    updatePullRequestGenerationRecord
  } = model
  const {
    aiGenerationEnabled: prAiGenerationEnabled,
    base: prBase,
    setBase: setPrBase,
    title: prTitle,
    setTitle: setPrTitle,
    imageUploadPending: prImageUploadPending,
    imageUploadPendingRef: prImageUploadPendingRef,
    onImageUploadPending: onPrImageUploadPending,
    body: prBody,
    setBody: setPrBody,
    draft: prDraft,
    setDraft: setPrDraft,
    fieldRevisions: prFieldRevisions,
    fieldsAreSeedPlaceholders: prFieldsAreSeedPlaceholders,
    stackedCreationSupported: prStackedCreationSupported,
    bitbucketDraftCreationSupported: prBitbucketDraftCreationSupported,
    repoDefaultBaseRef: prRepoDefaultBaseRef,
    baseQuery: prBaseQuery,
    setBaseQuery: setPrBaseQuery,
    baseResults: prBaseResults,
    setBaseResults: setPrBaseResults,
    baseSearchPending: prBaseSearchPending,
    baseSearchError: prBaseSearchError,
    generating: prGenerating,
    generateError: prGenerateError,
    generateDisabled: prGenerateDisabled,
    generateDisabledReason: prGenerateDisabledReason,
    handleGenerate: handleGeneratePullRequestFields,
    handleCancelGenerate: handleCancelGeneratePullRequestFields,
    applyGeneratedFields: applyGeneratedPullRequestFields,
    initializedFromEligibility: pullRequestFieldsInitialized
  } = useCreatePullRequestDialogFields({
    open: createComposerOpen,
    repoId: repo?.id ?? '',
    worktreeId: activeWorktreeId,
    worktreePath: activeWorktreePath ?? '',
    branch,
    workspace: activeWorktree,
    eligibility: hostedReviewCreation,
    repo,
    settings: ownerSettings,
    target: ownerTarget,
    submitting: isCreatingPr,
    prCreationDefaults,
    sourceControlAiActionsVisible,
    // Preserve the draft when a hard refresh error hides the composer so title/body/base survive recovery for the same context.
    retainDraftWhenClosed: true,
    generation: {
      generating: activePullRequestGenerationRecord?.status === 'running',
      generateError: activePullRequestGenerationRecord?.error ?? null,
      seedRestoreKey: activePullRequestGenerationSeedRestoreKey,
      seed:
        activePullRequestGenerationRecord?.editedFields?.fields ??
        activePullRequestGenerationRecord?.seed ??
        null,
      seedFieldRevisions:
        activePullRequestGenerationRecord?.editedFields?.revisions ??
        activePullRequestGenerationRecord?.seedFieldRevisions ??
        null,
      onSeedRestored: handlePullRequestGenerationSeedRestored,
      onGenerate: handleGeneratePullRequestFieldsForActive,
      onCancelGenerate: handleCancelGeneratePullRequestFieldsForActive
    }
  })
  const stackParentReview = useHostedReviewStackParent({
    enabled: hostedReviewCreateProvider === 'github' && prStackedCreationSupported,
    repoPath: repo?.path ?? '',
    repoId: repo?.id ?? null,
    base: prBase,
    // Use the repo default; eligibility's default may be the stacked worktree's parent branch.
    repoDefaultBase: prRepoDefaultBaseRef,
    head: branch,
    fetchHostedReviewForBranch
  })
  useEffect(() => {
    // Generation can finish while hidden after a workspace switch; hydrate when its composer returns.
    if (
      !activePullRequestGenerationKey ||
      !activePullRequestGenerationRecord ||
      activePullRequestGenerationRecord.status !== 'succeeded' ||
      !activePullRequestGenerationRecord.result ||
      activePullRequestGenerationRecord.hydrated ||
      !pullRequestFieldsInitialized
    ) {
      return
    }
    if (
      !shouldHydratePullRequestGenerationResult({
        record: activePullRequestGenerationRecord
      })
    ) {
      return
    }
    applyGeneratedPullRequestFields(
      activePullRequestGenerationRecord.result,
      activePullRequestGenerationRecord.seedFieldRevisions
    )
    updatePullRequestGenerationRecord(activePullRequestGenerationKey, (record) => {
      if (
        !record ||
        record.context.requestId !== activePullRequestGenerationRecord.context.requestId
      ) {
        return null
      }
      return {
        ...record,
        hydrated: true
      }
    })
  }, [
    activePullRequestGenerationKey,
    activePullRequestGenerationRecord,
    applyGeneratedPullRequestFields,
    pullRequestFieldsInitialized,
    updatePullRequestGenerationRecord
  ])
  const handlePrBaseChange = useCallback(
    (value: string): void => {
      setCreatePrError(null)
      setPrBase(value)
    },
    [setPrBase, setCreatePrError]
  )
  const handlePrTitleChange = useCallback(
    (value: string): void => {
      setCreatePrError(null)
      setPrTitle(value)
    },
    [setPrTitle, setCreatePrError]
  )
  const stateRequestKey =
    repo && branch
      ? activeGitLabReview
        ? checksPanelHostedReviewAsyncResultKey(
            hostedReviewCacheKey,
            branch,
            activeGitLabReview.provider,
            activeGitLabReview.number,
            activeGitLabReview.gitlabProject,
            activeGitLabReview.headSha
          )
        : checksPanelAsyncResultKey(prCacheKey, branch, prNumber, pr?.prRepo, pr?.headSha)
      : ''
  asyncResultKeyRef.current = stateRequestKey

  const isCurrentAsyncResult = useCallback(
    (requestKey: string) =>
      shouldCommitChecksPanelAsyncResult(asyncResultKeyRef.current, requestKey),
    [asyncResultKeyRef]
  )
  useEffect(() => {
    // Ignore headSha because the PR head can move while the agent starts.
    if (
      agentComposerState?.commentResolution &&
      checksPanelReviewStableKey(agentComposerState.commentResolution.reviewContextKey) !==
        checksPanelReviewStableKey(stateRequestKey)
    ) {
      setAgentComposerState(null)
      if (!commentResolutionLaunchAcceptedRef.current) {
        pendingCommentResolutionRef.current = null
        claimedCommentResolutionRef.current = null
        clearPendingPRCommentAiAck()
      }
    }
  }, [
    agentComposerState?.commentResolution,
    stateRequestKey,
    claimedCommentResolutionRef,
    pendingCommentResolutionRef,
    setAgentComposerState,
    commentResolutionLaunchAcceptedRef
  ])
  return {
    prAiGenerationEnabled,
    prBase,
    setPrBase,
    prTitle,
    setPrTitle,
    prImageUploadPending,
    prImageUploadPendingRef,
    onPrImageUploadPending,
    prBody,
    setPrBody,
    prDraft,
    setPrDraft,
    prFieldRevisions,
    prFieldsAreSeedPlaceholders,
    prStackedCreationSupported,
    prBitbucketDraftCreationSupported,
    prRepoDefaultBaseRef,
    prBaseQuery,
    setPrBaseQuery,
    prBaseResults,
    setPrBaseResults,
    prBaseSearchPending,
    prBaseSearchError,
    prGenerating,
    prGenerateError,
    prGenerateDisabled,
    prGenerateDisabledReason,
    handleGeneratePullRequestFields,
    handleCancelGeneratePullRequestFields,
    applyGeneratedPullRequestFields,
    pullRequestFieldsInitialized,
    stackParentReview,
    handlePrBaseChange,
    handlePrTitleChange,
    stateRequestKey,
    isCurrentAsyncResult
  }
}

export type ChecksPanelComposerState = ReturnType<typeof useChecksPanelComposerState>
