import { resolveSourceControlAiEnabled } from '../../../../../../shared/source-control/ai/source-control-ai-operation-policy'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { useCallback, useEffect } from 'react'
import { shouldHydratePullRequestGenerationResult } from '@/store/slices/hosted-review/generation/pull-request-generation'
import { hasConfiguredSourceControlTextGenerationDefaults } from '../ai/text-generation-defaults'
import type { SourceControlAi } from '../ai/use-ai'
import { useCreatePullRequestDialogFields } from '../../hosted-review/creation/useCreatePullRequestDialogFields'
import { useHostedReviewStackParent } from '../../hosted-review/provider-actions/useHostedReviewStackParent'
import type { SourceControlStoreActions } from '../listing/use-store-actions'
import { useSourceControlSectionActive } from '../panel/worktree-scope'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type { SourceControlHostedReviewState } from './use-hosted-review-state'
import type { SourceControlPullRequestGeneration } from './use-pull-request-generation'

export function useSourceControlCreateReviewComposer({
  activePullRequestGenerationKey,
  activePullRequestGenerationRecord,
  activePullRequestGenerationSeedRestoreKey,
  activeRepo,
  activeRepoTarget,
  activeWorktreeId,
  activeWorktree,
  branchName,
  effectiveBaseRef,
  fetchHostedReviewForBranch,
  handleBranchChangedByPullRequestGeneration,
  handleCancelGeneratePullRequestFieldsForActive,
  handleGeneratePullRequestFieldsForActive,
  handlePullRequestGenerationSeedRestored,
  hostedReviewCreateProvider,
  hostedReviewCreation,
  isCreatingPr,
  openPullRequestGenerationDialog,
  operationStore,
  resolvedPrCreationDefaults,
  settings,
  sourceControlAiActionsVisible,
  updatePullRequestGenerationRecord,
  worktreePath
}: {
  activePullRequestGenerationKey: SourceControlPullRequestGeneration['activePullRequestGenerationKey']
  activePullRequestGenerationRecord: SourceControlPullRequestGeneration['activePullRequestGenerationRecord']
  activePullRequestGenerationSeedRestoreKey: SourceControlPullRequestGeneration['activePullRequestGenerationSeedRestoreKey']
  activeRepo: SourceControlWorktreeContext['activeRepo']
  activeRepoTarget: SourceControlWorktreeContext['activeRepoTarget']
  activeWorktreeId: string | null
  activeWorktree?: SourceControlWorktreeContext['activeWorktree']
  branchName: string
  effectiveBaseRef: string | null
  fetchHostedReviewForBranch: SourceControlStoreActions['fetchHostedReviewForBranch']
  handleBranchChangedByPullRequestGeneration: () => Promise<void>
  handleCancelGeneratePullRequestFieldsForActive: SourceControlPullRequestGeneration['handleCancelGeneratePullRequestFieldsForActive']
  handleGeneratePullRequestFieldsForActive: SourceControlPullRequestGeneration['handleGeneratePullRequestFieldsForActive']
  handlePullRequestGenerationSeedRestored: SourceControlPullRequestGeneration['handlePullRequestGenerationSeedRestored']
  hostedReviewCreateProvider: SourceControlHostedReviewState['hostedReviewCreateProvider']
  hostedReviewCreation: SourceControlHostedReviewState['hostedReviewCreation']
  isCreatingPr: boolean
  openPullRequestGenerationDialog: SourceControlAi['openPullRequestGenerationDialog']
  operationStore: SourceControlWorktreeOperationState['operationStore']
  resolvedPrCreationDefaults: SourceControlAi['resolvedPrCreationDefaults']
  settings: SourceControlWorktreeContext['settings']
  sourceControlAiActionsVisible: boolean
  updatePullRequestGenerationRecord: SourceControlStoreActions['updatePullRequestGenerationRecord']
  worktreePath: string | null
}) {
  const sectionActive = useSourceControlSectionActive()
  const {
    aiGenerationEnabled,
    base,
    setBase,
    title,
    setTitle,
    imageUploadPending,
    imageUploadPendingRef: prImageUploadPendingRef,
    onImageUploadPending: onPrImageUploadPending,
    body,
    setBody,
    draft,
    setDraft,
    fieldRevisions: prFieldRevisions,
    fieldsAreSeedPlaceholders: prFieldsAreSeedPlaceholders,
    stackedCreationSupported,
    repoDefaultBaseRef,
    baseQuery,
    setBaseQuery,
    baseResults,
    setBaseResults,
    baseSearchPending,
    baseSearchError,
    generating,
    generateError,
    generateDisabled,
    generateDisabledReason,
    handleGenerate: handleGeneratePullRequestFields,
    handleCancelGenerate: handleCancelGeneratePullRequestFields,
    applyGeneratedFields: applyGeneratedPullRequestFields,
    initializedFromEligibility: pullRequestFieldsInitialized
  } = useCreatePullRequestDialogFields({
    open: hostedReviewCreation?.canCreate === true,
    repoId: activeRepo?.id ?? '',
    worktreeId: activeWorktreeId,
    worktreePath: worktreePath ?? '',
    branch: branchName,
    workspace: activeWorktree,
    eligibility: hostedReviewCreation,
    currentBaseRef: effectiveBaseRef,
    repo: activeRepo ?? null,
    settings,
    target: activeRepoTarget,
    operationStore,
    submitting: isCreatingPr,
    prCreationDefaults: resolvedPrCreationDefaults,
    sourceControlAiActionsVisible,
    onBranchChangedByGeneration: handleBranchChangedByPullRequestGeneration,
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
    enabled: sectionActive && hostedReviewCreateProvider === 'github' && stackedCreationSupported,
    repoPath: activeRepo?.path ?? '',
    repoId: activeRepo?.id ?? null,
    repoOwnerExecutionHostId: activeRepo ? getRepoExecutionHostId(activeRepo) : null,
    base,
    // Use the repo default; eligibility’s defaultBaseRef may be the stacked PR’s own target.
    repoDefaultBase: repoDefaultBaseRef,
    head: branchName,
    fetchHostedReviewForBranch
  })

  const handleGeneratePullRequestFieldsClick = useCallback((): void => {
    const currentSettings = useAppStore.getState().settings
    if (
      !currentSettings ||
      !resolveSourceControlAiEnabled({ settings: currentSettings, repo: activeRepo })
    ) {
      return
    }
    if (
      hasConfiguredSourceControlTextGenerationDefaults({
        actionId: 'pullRequest',
        settings: useAppStore.getState().settings,
        repo: activeRepo ?? null
      })
    ) {
      void handleGeneratePullRequestFields()
      return
    }
    openPullRequestGenerationDialog()
  }, [activeRepo, handleGeneratePullRequestFields, openPullRequestGenerationDialog])

  useEffect(() => {
    // Hydrate after the fields hook seeds defaults on remount, or those defaults overwrite generation.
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
    const result = activePullRequestGenerationRecord.result
    applyGeneratedPullRequestFields(result, activePullRequestGenerationRecord.seedFieldRevisions)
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

  return {
    handleGeneratePullRequestFields,
    onPrImageUploadPending,
    prFieldRevisions,
    prFieldsAreSeedPlaceholders,
    prImageUploadPendingRef,
    pullRequestFieldsInitialized,
    reviewForm: {
      base,
      setBase,
      repoDefaultBase: repoDefaultBaseRef,
      title,
      setTitle,
      body,
      setBody,
      draft,
      setDraft,
      stackedCreationSupported,
      stackParentReview,
      baseQuery,
      setBaseQuery,
      baseResults,
      setBaseResults,
      baseSearchPending,
      baseSearchError,
      imageUploadPending,
      aiGenerationEnabled,
      generating,
      generateDisabled,
      generateDisabledReason,
      generateError,
      onGenerate: handleGeneratePullRequestFieldsClick,
      onCancelGenerate: handleCancelGeneratePullRequestFields
    }
  }
}

export type SourceControlCreateReviewComposer = ReturnType<
  typeof useSourceControlCreateReviewComposer
>
