import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import { toast } from 'sonner'
import { formatCreateError } from '../../hosted-review/creation/create-pull-request-review-copy'
import { localizedCreateException } from '../../hosted-review/provider-actions/hosted-review-create-failure-copy'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  hostedReviewBaseMatchesHead,
  normalizeHostedReviewBaseRef as stripBaseRef,
  normalizeHostedReviewHeadRef
} from '../../../../../../shared/source-control/hosted-review/hosted-review-refs'
import { hostedReviewProviderSupportsDraft } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { clearPullRequestGenerationRequiresPushBeforeCreate } from '@/store/slices/hosted-review/generation/pull-request-generation'
import { translate } from '@/i18n/i18n'
import type { PullRequestGenerationFields } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { useGenerateBeforeCreatePullRequest } from '../../hosted-review/creation/use-generate-before-create-pull-request'
import { createdReviewIsForeground } from '../../hosted-review/creation/created-review-foreground'
import { readBranchIsEmpty } from './checks-panel-review-creation'
import { useChecksPanelCreatedReview } from './use-checks-panel-created-review'
import {
  createExceptionOutcome,
  createResultOutcome,
  type PullRequestCreateOutcome
} from './pull-request-create-outcome'
import { noCommitsState } from '../presentation/checks-panel-empty-state'
import { track } from '@/diagnostics/telemetry/telemetry'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelCreateReview(
  groups: Pick<
    ChecksPanelGroups,
    | 'workspace'
    | 'panel'
    | 'creation'
    | 'gitStatus'
    | 'review'
    | 'eligibility'
    | 'composer'
    | 'polling'
    | 'reviewActions'
    | 'branchActions'
  >
) {
  const { workspace, panel, creation, gitStatus, eligibility, composer, branchActions } = groups
  const { activeWorktreeId, activeWorktreePath, branch, repo } = workspace
  const { panelContextKey, panelContextKeyRef } = panel
  const { createPrInFlightRef, setCreatePrError, setCreatePrPushState, setIsCreatingPr } = creation
  const { setGitStatusRefreshNonce } = gitStatus
  const { createHostedReview, createStackedHostedReview, updatePullRequestGenerationRecord } =
    appStoreActions
  const {
    activePullRequestGenerationKey,
    createComposerOpen,
    eligibilityHeadOidRef,
    hostedReviewCreateCopy,
    hostedReviewCreateProvider,
    hostedReviewCreation,
    prCreationDefaults,
    pushBeforeCreate,
    remoteStatus
  } = eligibility
  const publishBeforeCreate =
    pushBeforeCreate &&
    (hostedReviewCreation?.blockedReason === 'no_upstream' || remoteStatus?.hasUpstream === false)
  const {
    handleGeneratePullRequestFields,
    prAiGenerationEnabled,
    prBase,
    prImageUploadPendingRef,
    prBody,
    prDraft,
    prFieldRevisions,
    prFieldsAreSeedPlaceholders,
    prGenerating,
    prTitle,
    pullRequestFieldsInitialized
  } = composer
  const { pushBeforeCreatePullRequest } = branchActions
  const handlePullRequestCreated = useChecksPanelCreatedReview(groups)
  const recordOutcome = useCallback(
    (outcome: PullRequestCreateOutcome, draft: boolean, published = false): void =>
      track('pull_request_create_outcome', {
        provider:
          hostedReviewCreateProvider === 'github' || hostedReviewCreateProvider === 'gitlab'
            ? hostedReviewCreateProvider
            : 'other',
        outcome,
        draft: draft && hostedReviewProviderSupportsDraft(hostedReviewCreateProvider),
        published
      }),
    [hostedReviewCreateProvider]
  )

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

      const headOid = eligibilityHeadOidRef.current
      const pushState = { contextKey: requestContextKey, headOid }
      if (panelShowsRequest) {
        createPrInFlightRef.current = requestContextKey
        setCreatePrPushState({ ...pushState, pushFirst: pushBeforeCreate })
        setIsCreatingPr(true)
        setCreatePrError(null)
      }
      let pushed = false
      let needsPushAgain = false
      try {
        if (
          publishBeforeCreate &&
          (await readBranchIsEmpty(activeWorktreeId, worktreePath, headOid, base, true, true))
        ) {
          recordOutcome('branch_not_ready', fields.draft)
          showCreateError(noCommitsState(hostedReviewCreateCopy.reviewLabel, translate).description)
          return
        }
        if (pushBeforeCreate) {
          const pushError = await pushBeforeCreatePullRequest(publishBeforeCreate)
          if (pushError !== null) {
            recordOutcome('push_failed', fields.draft)
            showCreateError(pushError)
            return
          }
          pushed = true
          if (activePullRequestGenerationKey) {
            updatePullRequestGenerationRecord(
              activePullRequestGenerationKey,
              clearPullRequestGenerationRequiresPushBeforeCreate
            )
          }
        }
        const createInput = {
          repoId: repo.id,
          repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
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
        const result = stacked
          ? await createStackedHostedReview(repo.path, createInput)
          : await createHostedReview(repo.path, createInput)
        recordOutcome(createResultOutcome(result), fields.draft, pushed && publishBeforeCreate)
        // Read before linking changes the panel context key.
        const panelShowsReview = panel.mountedRef.current && isCurrentCreateRequest()
        if (result.ok) {
          const foreground = createdReviewIsForeground(activeWorktreeId, panelShowsReview)
          await handlePullRequestCreated(
            { provider: hostedReviewCreateProvider, number: result.number, url: result.url },
            panelShowsReview
          )
          if (prCreationDefaults.openAfterCreate && foreground) {
            openAppHttpLink(result.url, { worktreeId: activeWorktreeId })
          }
          return
        }
        needsPushAgain = result.reason === 'no_upstream' || result.reason === 'needs_push'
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
        recordOutcome(createExceptionOutcome(error), fields.draft, pushed && publishBeforeCreate)
        showCreateError(localizedCreateException(error, hostedReviewCreateCopy.reviewLabel))
      } finally {
        if (createPrInFlightRef.current === requestContextKey) {
          createPrInFlightRef.current = null
          setIsCreatingPr(false)
          // A retry after a landed push only creates.
          setCreatePrPushState(
            pushed && !needsPushAgain ? { ...pushState, pushFirst: false } : null
          )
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
      handlePullRequestCreated,
      hostedReviewCreateCopy.providerName,
      hostedReviewCreateCopy.reviewLabel,
      hostedReviewCreateCopy.titleLabel,
      hostedReviewCreateProvider,
      panel.mountedRef,
      panelContextKey,
      prBase,
      prImageUploadPendingRef,
      prBody,
      prCreationDefaults.openAfterCreate,
      prCreationDefaults.useTemplate,
      prDraft,
      prGenerating,
      prTitle,
      pushBeforeCreate,
      pushBeforeCreatePullRequest,
      publishBeforeCreate,
      recordOutcome,
      eligibilityHeadOidRef,
      setCreatePrPushState,
      repo,
      updatePullRequestGenerationRecord,
      setIsCreatingPr,
      setGitStatusRefreshNonce,
      createPrInFlightRef,
      panelContextKeyRef,
      setCreatePrError
    ]
  )
  const clearCreatePrError = useCallback(() => setCreatePrError(null), [setCreatePrError])
  const onStopped = useCallback(() => recordOutcome('stopped', prDraft), [prDraft, recordOutcome])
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
    onStopped,
    repo
  })
  return { handleCreatePullRequest }
}

export type ChecksPanelCreateReviewState = ReturnType<typeof useChecksPanelCreateReview>
