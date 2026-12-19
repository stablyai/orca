import { useCallback } from 'react'
import { toast } from 'sonner'
import { formatCreateError } from '../../hosted-review/creation/create-pull-request-review-copy'
import {
  hostedReviewBaseMatchesHead,
  normalizeHostedReviewBaseRef as stripBaseRef,
  normalizeHostedReviewHeadRef
} from '../../../../../../shared/source-control/hosted-review/hosted-review-refs'
import { hostedReviewProviderSupportsDraft } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { ChecksPanelReviewState } from '../review-state/use-checks-panel-review-state'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelComposerState } from './use-checks-panel-composer-state'
import type { ChecksPanelBranchActionsState } from './use-checks-panel-branch-actions'
import { clearPullRequestGenerationRequiresPushBeforeCreate } from '@/store/slices/hosted-review/generation/pull-request-generation'
import { translate } from '@/i18n/i18n'
import type { PullRequestGenerationFields } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { useGenerateBeforeCreatePullRequest } from '../../hosted-review/creation/use-generate-before-create-pull-request'
import { createdReviewIsForeground } from '../../hosted-review/creation/created-review-foreground'
import {
  useChecksPanelCreatedReview,
  type ChecksPanelCreatedReviewInput
} from './use-checks-panel-created-review'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  trackPullRequestPageAction,
  type PullRequestPageSurface
} from '../pull-request-sidebar-telemetry'

type ChecksPanelCreateReviewInput = ChecksPanelCreatedReviewInput &
  Pick<
    ChecksPanelReviewState,
    | 'activePullRequestGenerationKey'
    | 'createComposerOpen'
    | 'createPrPushFirst'
    | 'hostedReviewCreateCopy'
    | 'hostedReviewCreateProvider'
    | 'hostedReviewCreation'
    | 'prCreationDefaults'
  > &
  Pick<
    ChecksPanelControllerState,
    | 'activeWorktreePath'
    | 'createHostedReview'
    | 'createPrInFlightRef'
    | 'createStackedHostedReview'
    | 'mountedRef'
    | 'panelContextKey'
    | 'panelContextKeyRef'
    | 'setCreatePrError'
    | 'setGitStatusRefreshNonce'
    | 'setIsCreatingPr'
    | 'updatePullRequestGenerationRecord'
  > &
  Pick<
    ChecksPanelComposerState,
    'prImageUploadPendingRef' | 'prBase' | 'prBody' | 'prDraft' | 'prGenerating' | 'prTitle'
  > &
  Pick<ChecksPanelComposerState, 'handleGeneratePullRequestFields' | 'prAiGenerationEnabled'> &
  Pick<
    ChecksPanelComposerState,
    'prFieldRevisions' | 'prFieldsAreSeedPlaceholders' | 'pullRequestFieldsInitialized'
  > &
  Pick<ChecksPanelBranchActionsState, 'pushBeforeCreatePullRequest'>

export function useChecksPanelCreateReview(
  model: ChecksPanelCreateReviewInput,
  surface: PullRequestPageSurface = 'sidebar'
) {
  const {
    activePullRequestGenerationKey,
    activeWorktreeId,
    activeWorktreePath,
    branch,
    createComposerOpen,
    createHostedReview,
    createPrInFlightRef,
    createPrPushFirst,
    createStackedHostedReview,
    handleGeneratePullRequestFields,
    hostedReviewCreateCopy,
    hostedReviewCreateProvider,
    hostedReviewCreation,
    panelContextKey,
    panelContextKeyRef,
    prAiGenerationEnabled,
    prBase,
    prImageUploadPendingRef,
    prBody,
    prCreationDefaults,
    prDraft,
    prFieldRevisions,
    prFieldsAreSeedPlaceholders,
    prGenerating,
    prTitle,
    pullRequestFieldsInitialized,
    pushBeforeCreatePullRequest,
    repo,
    setCreatePrError,
    setGitStatusRefreshNonce,
    setIsCreatingPr,
    updatePullRequestGenerationRecord
  } = model
  const handlePullRequestCreated = useChecksPanelCreatedReview(model)

  const createPullRequest = useCallback(
    async (stacked = false, generated?: PullRequestGenerationFields): Promise<void> => {
      const requestContextKey = panelContextKey
      // A late click-owned run still links its original branch, but may update only a panel still showing it.
      const panelShowsRequest = panelContextKeyRef.current === requestContextKey
      if (
        !repo ||
        !branch ||
        !createComposerOpen ||
        prGenerating ||
        (panelShowsRequest && createPrInFlightRef.current)
      ) {
        return
      }
      const isCurrentCreateRequest = (): boolean =>
        panelContextKeyRef.current === requestContextKey &&
        createPrInFlightRef.current === requestContextKey
      const showCreateError = (message: string): void => {
        if (isCurrentCreateRequest()) {
          setCreatePrError(message)
        }
      }
      if (prImageUploadPendingRef.current) {
        return
      }
      const fields = generated ?? { base: prBase, title: prTitle, body: prBody, draft: prDraft }
      const base = fields.base.trim()
      const baseBranch = stripBaseRef(base)
      const title = fields.title.trim()
      const worktreePath = activeWorktreePath ?? repo.path
      const invalidFieldsError = !title
        ? translate(
            'auto.components.right.sidebar.SourceControl.f3a8b2c1d0e5',
            'Enter a {{value0}} title.',
            {
              value0: hostedReviewCreateCopy.reviewLabel
            }
          )
        : !baseBranch || hostedReviewBaseMatchesHead(base, branch)
          ? translate(
              'auto.components.right.sidebar.SourceControl.ae743199cd',
              'Choose a different base branch before creating a {{value0}}.',
              { value0: hostedReviewCreateCopy.reviewLabel }
            )
          : null
      if (invalidFieldsError) {
        if (panelShowsRequest) {
          setCreatePrError(invalidFieldsError)
        }
        return
      }

      if (panelShowsRequest) {
        createPrInFlightRef.current = requestContextKey
        setIsCreatingPr(true)
        setCreatePrError(null)
      }
      let pushed = false
      try {
        const shouldPushBeforeCreate =
          createPrPushFirst || hostedReviewCreation?.blockedReason === 'needs_push'
        if (shouldPushBeforeCreate) {
          const ok = await pushBeforeCreatePullRequest()
          if (!ok) {
            showCreateError(
              translate(
                'sourceControl.createReviewFailure.pushFailed',
                'Push failed. Resolve the push error, then try again.'
              )
            )
            return
          }
          pushed = true
        }
        const createInput = {
          repoId: repo.id,
          provider: hostedReviewCreateProvider,
          base,
          head: normalizeHostedReviewHeadRef(branch),
          title,
          body: fields.body,
          draft: fields.draft && hostedReviewProviderSupportsDraft(hostedReviewCreateProvider),
          worktreePath,
          useTemplate: prCreationDefaults.useTemplate
        }
        if (prImageUploadPendingRef.current) {
          return
        }
        trackPullRequestPageAction({
          surface,
          provider: hostedReviewCreateProvider,
          action: 'create_review',
          placement: 'empty_state',
          detail: createInput.draft ? 'draft' : 'ready'
        })
        const result = stacked
          ? await createStackedHostedReview(repo.path, createInput)
          : await createHostedReview(repo.path, createInput)
        // Read before linking changes the panel context key.
        const panelShowsReview = model.mountedRef.current && isCurrentCreateRequest()
        if (result.ok) {
          const foreground = createdReviewIsForeground(activeWorktreeId, panelShowsReview)
          await handlePullRequestCreated(
            { provider: hostedReviewCreateProvider, number: result.number, url: result.url },
            panelShowsReview
          )
          if (prCreationDefaults.openAfterCreate && foreground) {
            openAppHttpLink(result.url, { worktreeId: activeWorktreeId })
          }
          if (activePullRequestGenerationKey) {
            updatePullRequestGenerationRecord(
              activePullRequestGenerationKey,
              clearPullRequestGenerationRequiresPushBeforeCreate
            )
          }
          return
        }
        if ('existingReview' in result && result.existingReview?.url) {
          const number = result.existingReview.number
          toast.success(
            number
              ? translate(
                  'auto.components.right.sidebar.ChecksPanel.b6ce28da5b',
                  '{{value0}} #{{value1}} is already open',
                  { value0: hostedReviewCreateCopy.titleLabel, value1: number }
                )
              : translate(
                  'auto.components.right.sidebar.ChecksPanel.cf9e69f3be',
                  '{{value0}} is already open',
                  { value0: hostedReviewCreateCopy.titleLabel }
                ),
            {
              action: {
                label: translate(
                  'auto.components.right.sidebar.ChecksPanel.192e686e57',
                  'Open on {{value0}}',
                  { value0: hostedReviewCreateCopy.providerName }
                ),
                onClick: () =>
                  openAppHttpLink(result.existingReview!.url, { worktreeId: activeWorktreeId })
              }
            }
          )
          if (number) {
            await handlePullRequestCreated(
              { provider: hostedReviewCreateProvider, number, url: result.existingReview.url },
              panelShowsReview
            )
            if (activePullRequestGenerationKey) {
              updatePullRequestGenerationRecord(
                activePullRequestGenerationKey,
                clearPullRequestGenerationRequiresPushBeforeCreate
              )
            }
            return
          }
        }
        // Stack registration can fail after PR creation; link the existing PR before reporting the stack error.
        if ('createdReview' in result && result.createdReview?.url) {
          const { number, url } = result.createdReview
          if (number) {
            await handlePullRequestCreated(
              { provider: hostedReviewCreateProvider, number, url },
              panelShowsReview
            )
          }
        }
        showCreateError(formatCreateError(result, pushed, hostedReviewCreateProvider))
      } catch (error) {
        showCreateError(
          error instanceof Error
            ? error.message
            : translate(
                'auto.components.right.sidebar.SourceControl.e2b7a1c0d9f4',
                'Failed to create {{value0}}',
                { value0: hostedReviewCreateCopy.reviewLabel }
              )
        )
      } finally {
        if (createPrInFlightRef.current === requestContextKey) {
          createPrInFlightRef.current = null
          setIsCreatingPr(false)
          setGitStatusRefreshNonce((value) => value + 1)
        }
      }
    },
    [
      activeWorktreePath,
      activeWorktreeId,
      activePullRequestGenerationKey,
      branch,
      createComposerOpen,
      createHostedReview,
      createStackedHostedReview,
      createPrPushFirst,
      handlePullRequestCreated,
      hostedReviewCreateCopy.providerName,
      hostedReviewCreateCopy.reviewLabel,
      hostedReviewCreateCopy.titleLabel,
      hostedReviewCreateProvider,
      hostedReviewCreation?.blockedReason,
      model.mountedRef,
      panelContextKey,
      prBase,
      prImageUploadPendingRef,
      prBody,
      prCreationDefaults.openAfterCreate,
      prCreationDefaults.useTemplate,
      prDraft,
      prGenerating,
      prTitle,
      pushBeforeCreatePullRequest,
      repo,
      surface,
      updatePullRequestGenerationRecord,
      setIsCreatingPr,
      setGitStatusRefreshNonce,
      createPrInFlightRef,
      panelContextKeyRef,
      setCreatePrError
    ]
  )
  const clearCreatePrError = useCallback(() => setCreatePrError(null), [setCreatePrError])
  const { handleCreatePullRequest } = useGenerateBeforeCreatePullRequest({
    aiGenerationEnabled: prAiGenerationEnabled,
    canCreate: createComposerOpen,
    clearCreateError: clearCreatePrError,
    createPullRequest,
    fields: { base: prBase, title: prTitle, body: prBody, draft: prDraft },
    fieldRevisions: prFieldRevisions,
    fieldsInitialized: pullRequestFieldsInitialized,
    fieldsAreSeedPlaceholders: prFieldsAreSeedPlaceholders,
    generatePullRequestFields: handleGeneratePullRequestFields,
    generationKey: activePullRequestGenerationKey,
    repo
  })
  return { handlePullRequestCreated, handleCreatePullRequest }
}

export type ChecksPanelCreateReviewState = ReturnType<typeof useChecksPanelCreateReview>
