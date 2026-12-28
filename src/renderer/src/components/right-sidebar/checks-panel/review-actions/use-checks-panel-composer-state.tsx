import { useCallback, useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { useCreatePullRequestDialogFields } from '../../hosted-review/creation/useCreatePullRequestDialogFields'
import { useHostedReviewStackParent } from '../../hosted-review/provider-actions/useHostedReviewStackParent'
import { shouldHydratePullRequestGenerationResult } from '@/store/slices/hosted-review/generation/pull-request-generation'
import {
  checksPanelAsyncResultKey,
  checksPanelHostedReviewAsyncResultKey,
  shouldCommitChecksPanelAsyncResult
} from '../refresh/checks-panel-async-result-key'
import {
  checksPanelReviewStableKey,
  clearPendingPRCommentAiAck
} from '../comments/pr-comments-ai-launch-ack'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelComposerState({
  workspace,
  readTracking,
  creation,
  agentLaunch,
  review,
  eligibility,
  generation
}: Pick<
  ChecksPanelGroups,
  | 'workspace'
  | 'readTracking'
  | 'creation'
  | 'agentLaunch'
  | 'review'
  | 'eligibility'
  | 'generation'
>) {
  const {
    activeWorktreeId,
    activeWorktree,
    activeWorktreePath,
    branch,
    repo,
    ownerSettings,
    ownerTarget,
    operationStore
  } = workspace
  const { asyncResultKeyRef } = readTracking
  const { isCreatingPr, setCreatePrError } = creation
  const {
    agentComposerState,
    setAgentComposerState,
    pendingCommentResolutionRef,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef
  } = agentLaunch
  const { fetchHostedReviewForBranch, updatePullRequestGenerationRecord } = appStoreActions
  const { activeGitLabReview, hostedReviewCacheKey, pr, prCacheKey, prNumber } = review
  const {
    activePullRequestGenerationKey,
    activePullRequestGenerationRecord,
    activePullRequestGenerationSeedRestoreKey,
    createComposerOpen,
    hostedReviewCreateProvider,
    hostedReviewCreation,
    prCreationDefaults,
    sourceControlAiActionsVisible
  } = eligibility
  const {
    handleCancelGeneratePullRequestFieldsForActive,
    handleGeneratePullRequestFieldsForActive,
    handlePullRequestGenerationSeedRestored
  } = generation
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
    operationStore,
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
    repoOwnerExecutionHostId: repo ? getRepoExecutionHostId(repo) : null,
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
    composer: {
      prAiGenerationEnabled,
      prBase,
      prTitle,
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
      pullRequestFieldsInitialized,
      stackParentReview,
      handlePrBaseChange,
      handlePrTitleChange
    },
    activeRead: { stateRequestKey, isCurrentAsyncResult }
  }
}

export type ChecksPanelComposerState = ReturnType<typeof useChecksPanelComposerState>
