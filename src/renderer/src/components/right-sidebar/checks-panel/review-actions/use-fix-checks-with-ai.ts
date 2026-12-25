import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import { useCallback } from 'react'
import { toast } from 'sonner'
import {
  buildFixBrokenChecksPrompt,
  collectFixChecksPromptDetails,
  getBrokenChecks,
  hasGitHubCheckHandle
} from '../../../../../../shared/source-control/checks/pr-checks-fix-prompt'
import { loadGitLabJobLogDetails } from '@/runtime/repository-gitlab/gitlab-job-trace-client'
import { startFixChecksAgent } from '@/lib/source-control/checks/fix-checks-agent-launch'
import { isActiveWorkspaceCopy } from '@/lib/source-control/checks/fix-checks-agent-placement'
import { workspaceNavigationToastAction } from '@/lib/workspace/activation/workspace-navigation-toast-action'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '@/lib/workspace/display/worktree-default-display-name'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { ChecksPanelCheckAndReviewActionsInput } from './check-and-review-action-dependencies'
import { runWithFinally } from '@/lib/run-with-finally'
import { useStateByKey } from '@/hooks/use-state-by-key'

export function useFixChecksWithAI(model: ChecksPanelCheckAndReviewActionsInput) {
  const {
    activeReview,
    activeWorktree,
    activeWorktreeId,
    checks,
    fetchPRCheckDetails,
    gitLabPipelineCheck,
    gitLabProjectRefRef,
    pr,
    repo,
    reviewActionKey,
    sourceControlAiActionsVisible
  } = model
  const [isFixingChecksWithAI, setIsFixingChecksWithAI] = useStateByKey<boolean>(
    reviewActionKey,
    false
  )
  // Read outside the callback so its deps name exactly what it uses.
  const prRepo = pr?.prRepo ?? null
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
    const workspaceHostId =
      getResolvedExecutionHostIdForWorktree(useAppStore.getState(), activeWorktreeId) ?? undefined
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
                      prRepo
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
        const current = useAppStore
          .getState()
          .getKnownWorktreeById(activeWorktreeId, workspaceHostId)
        if (
          current &&
          activeWorktree &&
          resolveWorktreeBranchLabel(current) !== resolveWorktreeBranchLabel(activeWorktree)
        ) {
          toast.error(
            translate(
              'checksPanel.fixNotStartedBranchChanged',
              'Fix not started: the workspace is no longer on {{branch}}.',
              { branch: resolveWorktreeBranchLabel(activeWorktree) }
            )
          )
          return
        }
        if (hasWorktreeSleepIntent(activeWorktreeId)) {
          toast.error(
            translate(
              'checksPanel.fixNotStartedAsleep',
              'Fix not started: the workspace was put to sleep.'
            )
          )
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
          workspaceHostId,
          keepsViewIfLeft: true,
          groupId: activeWorktreeId,
          launchSource: 'task_page'
        })
        if (started) {
          toast.success(
            translate(
              'auto.components.right.sidebar.ChecksPanel.2ef90c9819',
              'Started an AI agent for the broken checks.'
            ),
            current && !isActiveWorkspaceCopy(activeWorktreeId, workspaceHostId)
              ? {
                  description: resolveWorktreeDisplayName(current),
                  action: workspaceNavigationToastAction({
                    workspaceId: activeWorktreeId,
                    executionHostId: workspaceHostId
                  })
                }
              : undefined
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
    isFixingChecksWithAI,
    prRepo,
    repo,
    activeWorktree,
    sourceControlAiActionsVisible,
    setIsFixingChecksWithAI,
    gitLabProjectRefRef
  ])
  return { isFixingChecksWithAI, handleFixChecksWithAI }
}
