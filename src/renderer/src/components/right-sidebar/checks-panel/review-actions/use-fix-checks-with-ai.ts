import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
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
import { resolveWorktreeBranchLabel } from '@/lib/workspace/display/worktree-default-display-name'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { useAppStore } from '@/store/index'
import { hasWorktreeTeardownStarted } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import { useStateByKey } from '@/hooks/use-state-by-key'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useFixChecksWithAI({
  workspace,
  checksRead,
  readTracking,
  review,
  eligibility
}: Pick<
  ChecksPanelGroups,
  'workspace' | 'checksRead' | 'readTracking' | 'review' | 'eligibility'
>) {
  const { activeWorktree, activeWorktreeId, repo } = workspace
  const { checks, gitLabPipelineCheck } = checksRead
  const { gitLabProjectRefRef } = readTracking
  const { fetchPRCheckDetails } = appStoreActions
  const { activeReview, pr, reviewActionKey } = review
  const { sourceControlAiActionsVisible } = eligibility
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
        const state = useAppStore.getState()
        const current = state.getKnownWorktreeById(activeWorktreeId, workspaceHostId)
        const branchChanged =
          current &&
          activeWorktree &&
          resolveWorktreeBranchLabel(current) !== resolveWorktreeBranchLabel(activeWorktree)
        if (
          !current ||
          branchChanged ||
          hasWorktreeSleepIntent(activeWorktreeId) ||
          hasWorktreeTeardownStarted(
            state.deleteStateByWorktreeId,
            activeWorktreeId,
            workspaceHostId
          )
        ) {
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
