import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import React, { useCallback } from 'react'
import { toast } from 'sonner'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import { checksPanelLoadErrorMessage } from '../review-data/checks-panel-forge-owner'
import {
  buildFixBrokenChecksPrompt,
  collectFixChecksPromptDetails,
  getBrokenChecks,
  hasGitHubCheckHandle
} from '../../../../../../shared/source-control/checks/pr-checks-fix-prompt'

import { loadGitLabJobLogDetails } from '@/runtime/repository-gitlab/gitlab-job-trace-client'
import { startFixChecksAgent } from '@/lib/source-control/checks/fix-checks-agent-launch'
import { openChecksPanelHostedReviewUrl } from './checks-panel-hosted-review-click-routing'
import { isMacPlatform } from '../../../terminal-pane/links/terminal-link-open-hints'
import { translate } from '@/i18n/i18n'
import type { GitHubPRStackMapNavigationModifiers } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import type { ChecksPanelCheckAndReviewActionsInput } from './check-and-review-action-dependencies'
import { useChecksPanelReviewLinkActions } from './use-checks-panel-review-link-actions'
import { runWithFinally } from '@/lib/run-with-finally'
import { useStateByKey } from '@/hooks/use-state-by-key'

export function useChecksPanelCheckAndReviewActions(model: ChecksPanelCheckAndReviewActionsInput) {
  const {
    activeReview,
    activeWorktree,
    activeWorktreeId,
    asyncResultKeyRef,
    branch,
    checks,
    fetchHostedReviewForBranch,
    fetchPRCheckDetails,
    fetchPRChecks,
    fetchPRComments,
    fetchPRForBranch,
    gitLabPipelineCheck,
    gitLabProjectRefRef,
    isCurrentAsyncResult,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    panelContextKey,
    panelContextKeyRef,
    pr,
    prCacheKey,
    repo,
    reviewActionKey,
    setChecks,
    setChecksError,
    setChecksLoading,
    setComments,
    setCommentsError,
    setCommentsLoading,
    sourceControlAiActionsVisible,
    stateRequestKey
  } = model
  const [isFixingChecksWithAI, setIsFixingChecksWithAI] = useStateByKey<boolean>(
    reviewActionKey,
    false
  )
  const handleFixChecksWithAI = useCallback(async (): Promise<void> => {
    if (
      !sourceControlAiActionsVisible ||
      isFixingChecksWithAI ||
      !activeWorktreeId ||
      !activeReview ||
      !repo
    ) {
      return
    }
    // A failed parent pipeline joins the prompt by name and link; it has no job log to load.
    const fixChecks = gitLabPipelineCheck ? [gitLabPipelineCheck, ...checks] : checks
    const broken = getBrokenChecks(fixChecks)
    if (broken.length === 0) {
      toast.message(
        translate(
          'auto.components.right.sidebar.ChecksPanel.5594400d73',
          'No broken checks to fix.'
        )
      )
      return
    }
    const requestKey = stateRequestKey
    setIsFixingChecksWithAI(true)
    await runWithFinally(
      async () => {
        const checkRunDetailsByCheckKey = await collectFixChecksPromptDetails(
          fixChecks,
          async (check) => {
            const isGitLabJob = Boolean(check.gitlabJobId)
            if (
              !isGitLabJob &&
              (activeReview.provider === 'gitlab' || !hasGitHubCheckHandle(check))
            ) {
              return null
            }
            try {
              // Give GitLab fix prompts the same failure logs as the sidebar, not just check names.
              return isGitLabJob
                ? await loadGitLabJobLogDetails({
                    repoPath: repo.path,
                    repoId: repo.id,
                    repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree),
                    check,
                    projectRef: gitLabProjectRefRef.current
                  })
                : await fetchPRCheckDetails(
                    repo.path,
                    {
                      checkRunId: check.checkRunId,
                      workflowRunId: check.workflowRunId,
                      checkName: check.name,
                      url: check.url,
                      prRepo: pr?.prRepo ?? null
                    },
                    {
                      repoId: repo.id,
                      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
                      wakeWslDistro: true
                    }
                  )
            } catch {
              console.warn('[ChecksPanel] failed to load check details for AI fix prompt')
              return null
            }
          }
        )
        if (!isCurrentAsyncResult(requestKey)) {
          return
        }
        const basePrompt = buildFixBrokenChecksPrompt({
          reviewKind: activeReview.provider === 'gitlab' ? 'MR' : 'PR',
          reviewNumber: activeReview.number,
          reviewTitle: activeReview.title,
          reviewUrl: activeReview.url,
          checks: fixChecks,
          checkRunDetailsByCheckKey
        })
        const started = await startFixChecksAgent({
          repoId: repo.id,
          basePrompt,
          worktreeId: activeWorktreeId,
          groupId: activeWorktreeId,
          launchSource: 'task_page'
        })
        if (started) {
          toast.success(
            translate(
              'auto.components.right.sidebar.ChecksPanel.2ef90c9819',
              'Started an AI agent for the broken checks.'
            )
          )
        }
      },
      () => setIsFixingChecksWithAI(false)
    )
  }, [
    activeReview,
    activeWorktreeId,
    checks,
    fetchPRCheckDetails,
    gitLabPipelineCheck,
    isCurrentAsyncResult,
    isFixingChecksWithAI,
    pr?.prRepo,
    repo,
    activeWorktree,
    sourceControlAiActionsVisible,
    stateRequestKey,
    setIsFixingChecksWithAI,
    gitLabProjectRefRef
  ])

  // Read outside the callback so its deps name exactly what it uses.
  const activeWorktreeHead = activeWorktree?.head ?? null
  const refreshLinkedGitHubPullRequest = useCallback(
    async (linkedPRNumber: number): Promise<void> => {
      if (!repo || !branch) {
        return
      }
      const requestContextKey = panelContextKey
      const isCurrentRequestContext = (): boolean =>
        panelContextKeyRef.current === requestContextKey
      if (!isCurrentRequestContext()) {
        return
      }
      // Keep current results: a newly linked PR changes the read identity, and the section owners
      // reset and re-read; clearing here would strand them if this action is superseded.
      setChecksLoading(true)
      setCommentsLoading(true)
      let requestKey: string | null = null
      await runWithFinally(
        async () => {
          try {
            const refreshedPR = await fetchPRForBranch(repo.path, branch, {
              force: true,
              repoId: repo.id,
              repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
              worktreeId: activeWorktreeId ?? undefined,
              linkedPRNumber,
              userRefresh: true
            })
            if (!isCurrentRequestContext()) {
              return
            }
            await refreshHostedReviewCard(fetchHostedReviewForBranch, {
              repoPath: repo.path,
              repoId: repo.id,
              repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
              branch,
              currentHeadOid: activeWorktreeHead,
              linkedGitHubPR: linkedPRNumber,
              userRefresh: true,
              linkedGitLabMR,
              linkedBitbucketPR,
              linkedAzureDevOpsPR,
              linkedGiteaPR
            }).catch(() => null)
            if (!isCurrentRequestContext()) {
              return
            }
            if (!refreshedPR) {
              if (isCurrentAsyncResult(stateRequestKey)) {
                const message = translate(
                  'checksPanel.linkedReviewUnavailable',
                  'Could not load the linked pull request.'
                )
                setChecksError(message)
                setCommentsError(message)
              }
              return
            }
            const refreshedRequestKey = checksPanelAsyncResultKey(
              prCacheKey,
              branch,
              refreshedPR.number,
              refreshedPR.prRepo,
              refreshedPR.headSha
            )
            requestKey = refreshedRequestKey
            if (!isCurrentRequestContext()) {
              return
            }
            asyncResultKeyRef.current = refreshedRequestKey
            await Promise.all([
              fetchPRChecks(
                repo.path,
                refreshedPR.number,
                branch,
                refreshedPR.headSha,
                refreshedPR.prRepo,
                {
                  force: true,
                  repoId: repo.id,
                  repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
                  throwOnError: true,
                  wakeWslDistro: true,
                  userRefresh: true
                }
              )
                .then(
                  (result) => {
                    if (isCurrentAsyncResult(refreshedRequestKey)) {
                      setChecks(result)
                    }
                  },
                  (err) => {
                    if (!isCurrentAsyncResult(refreshedRequestKey)) {
                      return
                    }
                    console.warn('Failed to fetch PR checks:', err)
                    setChecksError(checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo)))
                  }
                )
                .finally(() => {
                  if (isCurrentAsyncResult(refreshedRequestKey)) {
                    setChecksLoading(false)
                  }
                }),
              fetchPRComments(repo.path, refreshedPR.number, {
                force: true,
                repoId: repo.id,
                repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
                prRepo: refreshedPR.prRepo,
                userRefresh: true,
                wakeWslDistro: true
              })
                .then(
                  (result) => {
                    if (isCurrentAsyncResult(refreshedRequestKey)) {
                      setComments(result)
                    }
                  },
                  (err) => {
                    if (!isCurrentAsyncResult(refreshedRequestKey)) {
                      return
                    }
                    console.warn('Failed to fetch PR comments:', err)
                    setComments(null)
                  }
                )
                .finally(() => {
                  if (isCurrentAsyncResult(refreshedRequestKey)) {
                    setCommentsLoading(false)
                  }
                })
            ])
          } catch (err) {
            if (isCurrentRequestContext() && isCurrentAsyncResult(requestKey ?? stateRequestKey)) {
              console.warn('Failed to refresh linked GitHub PR:', err)
              const message = checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo))
              setChecksError(message)
              setCommentsError(message)
            }
          }
        },
        () => {
          if (requestKey === null && isCurrentRequestContext()) {
            setChecksLoading(false)
            setCommentsLoading(false)
          }
          if (requestKey !== null && isCurrentAsyncResult(requestKey)) {
            setChecksLoading(false)
            setCommentsLoading(false)
          }
        }
      )
    },
    [
      activeWorktreeHead,
      activeWorktreeId,
      branch,
      fetchHostedReviewForBranch,
      fetchPRChecks,
      fetchPRComments,
      fetchPRForBranch,
      isCurrentAsyncResult,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitLabMR,
      panelContextKey,
      prCacheKey,
      repo,
      setChecksLoading,
      asyncResultKeyRef,
      setCommentsLoading,
      setChecks,
      setChecksError,
      panelContextKeyRef,
      setComments,
      setCommentsError,
      stateRequestKey
    ]
  )

  const handleOpenPR = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (activeReview?.url) {
        // Use shared link routing for in-app settings and the Shift+Cmd/Ctrl escape hatch.
        openChecksPanelHostedReviewUrl({
          url: activeReview.url,
          event: event.nativeEvent,
          isMac: isMacPlatform(),
          worktreeId: activeWorktreeId
        })
      }
    },
    [activeReview, activeWorktreeId]
  )

  const handleOpenStackPR = useCallback(
    (url: string, modifiers: GitHubPRStackMapNavigationModifiers) => {
      openChecksPanelHostedReviewUrl({
        url,
        event: modifiers,
        isMac: isMacPlatform(),
        worktreeId: activeWorktreeId
      })
    },
    [activeWorktreeId]
  )

  const {
    canUnlinkReview,
    handleUnlinkReview,
    handleLinkAnotherReview,
    handleLinkSuppressedPullRequest
  } = useChecksPanelReviewLinkActions(model, refreshLinkedGitHubPullRequest)
  return {
    canUnlinkReview,
    isFixingChecksWithAI,
    handleFixChecksWithAI,
    refreshLinkedGitHubPullRequest,
    handleOpenPR,
    handleOpenStackPR,
    handleUnlinkReview,
    handleLinkAnotherReview,
    handleLinkSuppressedPullRequest
  }
}

export type ChecksPanelCheckAndReviewActionsState = ReturnType<
  typeof useChecksPanelCheckAndReviewActions
>
