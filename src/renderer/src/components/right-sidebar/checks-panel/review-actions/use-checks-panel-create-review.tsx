import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { toast } from 'sonner'
import { formatCreateError } from '../../hosted-review/creation/create-pull-request-review-copy'
import {
  localizedCreateException,
  localizedCreateFailure
} from '../../hosted-review/provider-actions/hosted-review-create-failure-copy'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  hostedReviewBaseMatchesHead,
  normalizeHostedReviewBaseRef as stripBaseRef,
  normalizeHostedReviewHeadRef
} from '../../../../../../shared/source-control/hosted-review/hosted-review-refs'
import {
  hostedReviewProviderSupportsDraft,
  opensInForkParent,
  pullRequestTargetRepo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import { clearPullRequestGenerationRequiresPushBeforeCreate } from '@/store/slices/hosted-review/generation/pull-request-generation'
import { translate } from '@/i18n/i18n'
import type { PullRequestGenerationFields } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { useGenerateBeforeCreatePullRequest } from '../../hosted-review/creation/use-generate-before-create-pull-request'
import { createdReviewIsForeground } from '../../hosted-review/creation/created-review-foreground'
import { matchesCreatedGitLabReview } from '../refresh/checks-panel-git-status-snapshot'
import { useChecksPanelCreatedReview } from './use-checks-panel-created-review'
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
  const { createPrInFlightRef, setCreatePrError, setIsCreatingPr } = creation
  const { setGitStatusRefreshNonce } = gitStatus
  const { createHostedReview, createStackedHostedReview, updatePullRequestGenerationRecord } =
    appStoreActions
  const {
    activePullRequestGenerationKey,
    confirmedFork,
    createComposerOpen,
    createPrPushFirst,
    hostedReviewCreateCopy,
    hostedReviewCreateProvider,
    hostedReviewCreation,
    prCreationDefaults
  } = eligibility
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
  const visibleTargetIdRef = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    visibleTargetIdRef.current = panel.isPanelVisible ? (activeWorktreeId ?? undefined) : undefined
    return () => {
      visibleTargetIdRef.current = undefined
    }
  }, [activeWorktreeId, panel.isPanelVisible])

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
        : !baseBranch ||
            (hostedReviewBaseMatchesHead(base, branch) && !opensInForkParent(confirmedFork, repo))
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
          if (ok !== true) {
            showCreateError(
              ok === 'may-be-done'
                ? outcomeUnknownText()
                : translate(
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
          repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
          provider: hostedReviewCreateProvider,
          base,
          head: normalizeHostedReviewHeadRef(branch),
          title,
          body: fields.body,
          draft: fields.draft && hostedReviewProviderSupportsDraft(hostedReviewCreateProvider),
          worktreePath,
          useTemplate: prCreationDefaults.useTemplate,
          targetRepo: pullRequestTargetRepo(confirmedFork, repo)
        }
        if (prImageUploadPendingRef.current) {
          return
        }
        const startedInForeground = createdReviewIsForeground(
          activeWorktreeId,
          visibleTargetIdRef.current === activeWorktreeId
        )
        const result = stacked
          ? await createStackedHostedReview(repo.path, createInput)
          : await createHostedReview(repo.path, createInput)
        // Read before linking changes the panel context key.
        const panelShowsReview = panel.mountedRef.current && isCurrentCreateRequest()
        if (result.ok) {
          const foreground = createdReviewIsForeground(activeWorktreeId, panelShowsReview)
          await handlePullRequestCreated(
            { ...result, provider: hostedReviewCreateProvider },
            panelShowsReview
          )
          if (
            prCreationDefaults.openAfterCreate &&
            startedInForeground &&
            foreground &&
            createdReviewIsForeground(
              activeWorktreeId,
              panelShowsReview &&
                visibleTargetIdRef.current === activeWorktreeId &&
                (hostedReviewCreateProvider !== 'gitlab' ||
                  matchesCreatedGitLabReview(
                    panelContextKey,
                    panelContextKeyRef.current,
                    result.number
                  ))
            )
          ) {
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
            number && hostedReviewCreateProvider !== 'gitlab'
              ? translate(
                  'auto.components.right.sidebar.ChecksPanel.b6ce28da5b',
                  '{{value0}} #{{value1}} is already open',
                  { value0: hostedReviewCreateCopy.titleLabel, value1: number }
                )
              : translate(
                  'auto.components.right.sidebar.ChecksPanel.cf9e69f3be',
                  '{{value0}} is already open',
                  { value0: `${hostedReviewCreateCopy.titleLabel}${number ? ` !${number}` : ''}` }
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
              {
                provider: hostedReviewCreateProvider,
                number,
                url: result.existingReview.url,
                head: result.head
              },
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
        if ('createdReview' in result && result.createdReview?.url) {
          toast.error(localizedCreateFailure(result, hostedReviewCreateProvider))
          const { number, url } = result.createdReview
          if (number) {
            await handlePullRequestCreated(
              { provider: hostedReviewCreateProvider, number, url },
              panelShowsReview
            )
          }
          return
        }
        showCreateError(formatCreateError(result, pushed, hostedReviewCreateProvider))
      } catch (error) {
        showCreateError(localizedCreateException(error, hostedReviewCreateCopy.reviewLabel))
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
      confirmedFork,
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
      pushBeforeCreatePullRequest,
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
  return { handleCreatePullRequest }
}

export type ChecksPanelCreateReviewState = ReturnType<typeof useChecksPanelCreateReview>
