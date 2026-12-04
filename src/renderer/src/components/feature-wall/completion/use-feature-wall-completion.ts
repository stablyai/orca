import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FeatureWallWorkflowId } from '../../../../../shared/feature-education/explore/feature-wall-workflows'
import type { AgentsStepId } from '../../../../../shared/feature-education/explore/agents-orchestration-steps'
import type { WorkbenchStepId } from '../../../../../shared/feature-education/explore/workbench-steps'
import type { ReviewStepId } from '../../../../../shared/feature-education/explore/review-steps'
import type { FeatureWallTourDepthSummary } from '../../../../../shared/feature-education/explore/feature-wall-tour-depth'
import {
  getCommitMessageAgentCapability,
  isNamingOnlyTextAgent,
  isCustomAgentId,
  resolveCommitMessageAgentChoice
} from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { useAppStore } from '@/store/index'
import {
  FEATURE_WALL_AGENT_STEP_IDS,
  FEATURE_WALL_REVIEW_STEP_IDS,
  FEATURE_WALL_WORKBENCH_STEP_IDS,
  getFeatureWallCompletionProgress
} from './feature-wall-completion-progress'
import { hasFeatureWallUsageTracking } from './feature-wall-usage-tracking'
import { usePersistedFeatureWallCompletion } from './use-persisted-feature-wall-completion'
import { useFeatureWallSessionDepth } from './use-feature-wall-session-depth'
import { useMountedRef } from '@/hooks/useMountedRef'

export type FeatureWallCompletionState = {
  workflowDone: Record<FeatureWallWorkflowId, boolean>
  agentStepDone: Record<AgentsStepId, boolean>
  workbenchStepDone: Record<WorkbenchStepId, boolean>
  reviewStepDone: Record<ReviewStepId, boolean>
  markWorkflowVisited: (id: FeatureWallWorkflowId) => void
  markAgentStepVisited: (id: AgentsStepId) => void
  markWorkbenchStepVisited: (id: WorkbenchStepId) => void
  markReviewStepVisited: (id: ReviewStepId) => void
  refreshUsageAccountState: () => Promise<void>
  getTourDepthSummary: () => FeatureWallTourDepthSummary
}

export function useFeatureWallCompletion(
  isOpen: boolean,
  hasConnectedTaskSource: boolean,
  isCheckingTaskSources: boolean,
  orchestrationSkillInstalled: boolean,
  browserUseSkillInstalled: boolean,
  options: { onTourDepthSummaryChange?: (summary: FeatureWallTourDepthSummary) => void } = {}
): FeatureWallCompletionState {
  const { onTourDepthSummaryChange } = options
  const settings = useAppStore((s) => s.settings)
  const mountedRef = useMountedRef()
  const preflightStatus = useAppStore((s) => s.preflightStatus)
  const rateLimits = useAppStore((s) => s.rateLimits)
  const fetchRateLimits = useAppStore((s) => s.fetchRateLimits)
  const githubConfigured =
    preflightStatus?.gh.installed === true && preflightStatus.gh.authenticated === true
  const commitMessageAi = settings?.commitMessageAi
  const resolvedCommitMessageAgent =
    settings && commitMessageAi?.enabled === true
      ? resolveCommitMessageAgentChoice(
          commitMessageAi.agentId,
          settings.defaultTuiAgent,
          settings.disabledTuiAgents
        )
      : null
  const aiCommitPrConfigured =
    commitMessageAi?.enabled === true &&
    (isCustomAgentId(resolvedCommitMessageAgent)
      ? (commitMessageAi.customAgentCommand ?? '').trim().length > 0
      : resolvedCommitMessageAgent
        ? getCommitMessageAgentCapability(resolvedCommitMessageAgent) !== undefined &&
          !isNamingOnlyTextAgent(resolvedCommitMessageAgent)
        : false)

  const [counts, setCounts] = useState({ claude: 0, codex: 0 })
  const inFlightRef = useRef<Promise<{ claude: number; codex: number }> | null>(null)
  const persistedCompletion = usePersistedFeatureWallCompletion()
  const {
    visitedWorkflows,
    visitedAgentSteps,
    visitedWorkbenchSteps,
    visitedReviewSteps,
    completedWorkflows,
    completedAgentSteps,
    completedWorkbenchSteps,
    completedReviewSteps,
    markWorkflowVisited,
    markAgentStepVisited,
    markWorkbenchStepVisited,
    markReviewStepVisited,
    markWorkflowCompleted,
    markAgentStepCompleted,
    markWorkbenchStepCompleted,
    markReviewStepCompleted
  } = persistedCompletion

  const readCounts = useCallback(() => {
    if (inFlightRef.current == null) {
      inFlightRef.current = Promise.all([
        window.api.claudeAccounts.list().catch(() => null),
        window.api.codexAccounts.list().catch(() => null)
      ])
        .then(([c, x]) => ({ claude: c?.accounts.length ?? 0, codex: x?.accounts.length ?? 0 }))
        .finally(() => {
          inFlightRef.current = null
        })
    }
    return inFlightRef.current
  }, [])

  const refreshUsageAccountState = useCallback(async (): Promise<void> => {
    const n = await readCounts()
    if (mountedRef.current) {
      setCounts((p) => (p.claude === n.claude && p.codex === n.codex ? p : n))
    }
  }, [mountedRef, readCounts])

  const hasUsageAccount = hasFeatureWallUsageTracking({
    claudeManagedAccountCount: counts.claude,
    codexManagedAccountCount: counts.codex,
    claudeRateLimits: rateLimits.claude,
    codexRateLimits: rateLimits.codex
  })

  const sessionDepth = useFeatureWallSessionDepth({
    isOpen,
    hasConnectedTaskSource,
    isCheckingTaskSources,
    hasUsageAccount,
    orchestrationSkillInstalled,
    browserUseSkillInstalled,
    githubConfigured,
    aiCommitPrConfigured,
    onTourDepthSummaryChange
  })

  // Refresh on open and after external sign-in returns focus.
  useEffect(() => {
    if (isOpen) {
      void fetchRateLimits()
    }
  }, [fetchRateLimits, isOpen])

  useEffect(() => {
    if (!isOpen) {
      return
    }
    let stale = false
    const refresh = () => {
      void readCounts().then((n) => {
        if (!stale) {
          setCounts((p) => (p.claude === n.claude && p.codex === n.codex ? p : n))
        }
      })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      stale = true
      window.removeEventListener('focus', refresh)
    }
  }, [isOpen, settings?.claudeManagedAccounts, settings?.codexManagedAccounts, readCounts])

  const currentProgress = useMemo(
    () =>
      getFeatureWallCompletionProgress({
        visitedWorkflows,
        visitedAgentSteps,
        visitedWorkbenchSteps,
        visitedReviewSteps,
        hasConnectedTaskSource,
        isCheckingTaskSources,
        hasUsageAccount,
        orchestrationSkillInstalled,
        browserUseSkillInstalled,
        githubConfigured,
        aiCommitPrConfigured
      }),
    [
      aiCommitPrConfigured,
      browserUseSkillInstalled,
      githubConfigured,
      hasConnectedTaskSource,
      hasUsageAccount,
      isCheckingTaskSources,
      orchestrationSkillInstalled,
      visitedAgentSteps,
      visitedReviewSteps,
      visitedWorkbenchSteps,
      visitedWorkflows
    ]
  )

  // Keep acknowledged tour checkmarks sticky across later setup polls.
  useEffect(() => {
    if (!isOpen) {
      return
    }
    for (const id of Object.keys(currentProgress.workflowDone) as FeatureWallWorkflowId[]) {
      if (currentProgress.workflowDone[id] && !completedWorkflows.has(id)) {
        markWorkflowCompleted(id)
      }
    }
    for (const id of FEATURE_WALL_AGENT_STEP_IDS) {
      if (currentProgress.agentStepDone[id] && !completedAgentSteps.has(id)) {
        markAgentStepCompleted(id)
      }
    }
    for (const id of FEATURE_WALL_WORKBENCH_STEP_IDS) {
      if (currentProgress.workbenchStepDone[id] && !completedWorkbenchSteps.has(id)) {
        markWorkbenchStepCompleted(id)
      }
    }
    for (const id of FEATURE_WALL_REVIEW_STEP_IDS) {
      if (currentProgress.reviewStepDone[id] && !completedReviewSteps.has(id)) {
        markReviewStepCompleted(id)
      }
    }
  }, [
    completedAgentSteps,
    completedReviewSteps,
    completedWorkbenchSteps,
    completedWorkflows,
    currentProgress,
    isOpen,
    markAgentStepCompleted,
    markReviewStepCompleted,
    markWorkbenchStepCompleted,
    markWorkflowCompleted
  ])

  const { workflowDone, agentStepDone, workbenchStepDone, reviewStepDone } = useMemo(
    () =>
      getFeatureWallCompletionProgress({
        visitedWorkflows,
        visitedAgentSteps,
        visitedWorkbenchSteps,
        visitedReviewSteps,
        completedWorkflows,
        completedAgentSteps,
        completedWorkbenchSteps,
        completedReviewSteps,
        hasConnectedTaskSource,
        isCheckingTaskSources,
        hasUsageAccount,
        orchestrationSkillInstalled,
        browserUseSkillInstalled,
        githubConfigured,
        aiCommitPrConfigured
      }),
    [
      aiCommitPrConfigured,
      browserUseSkillInstalled,
      completedAgentSteps,
      completedReviewSteps,
      completedWorkbenchSteps,
      completedWorkflows,
      githubConfigured,
      hasConnectedTaskSource,
      hasUsageAccount,
      isCheckingTaskSources,
      orchestrationSkillInstalled,
      visitedAgentSteps,
      visitedReviewSteps,
      visitedWorkbenchSteps,
      visitedWorkflows
    ]
  )

  const {
    markWorkflowVisitedForSession: markSessionWorkflowVisited,
    markAgentStepVisitedForSession: markSessionAgentStepVisited,
    markWorkbenchStepVisitedForSession: markSessionWorkbenchStepVisited,
    markReviewStepVisitedForSession: markSessionReviewStepVisited,
    getTourDepthSummary
  } = sessionDepth

  const markWorkflowVisitedForSession = useCallback(
    (id: FeatureWallWorkflowId): void => {
      markWorkflowVisited(id)
      markSessionWorkflowVisited(id)
    },
    [markSessionWorkflowVisited, markWorkflowVisited]
  )
  const markAgentStepVisitedForSession = useCallback(
    (id: AgentsStepId): void => {
      markAgentStepVisited(id)
      markSessionAgentStepVisited(id)
    },
    [markAgentStepVisited, markSessionAgentStepVisited]
  )
  const markWorkbenchStepVisitedForSession = useCallback(
    (id: WorkbenchStepId): void => {
      markWorkbenchStepVisited(id)
      markSessionWorkbenchStepVisited(id)
    },
    [markSessionWorkbenchStepVisited, markWorkbenchStepVisited]
  )
  const markReviewStepVisitedForSession = useCallback(
    (id: ReviewStepId): void => {
      markReviewStepVisited(id)
      markSessionReviewStepVisited(id)
    },
    [markReviewStepVisited, markSessionReviewStepVisited]
  )

  return {
    workflowDone,
    agentStepDone,
    workbenchStepDone,
    reviewStepDone,
    markWorkflowVisited: markWorkflowVisitedForSession,
    markAgentStepVisited: markAgentStepVisitedForSession,
    markWorkbenchStepVisited: markWorkbenchStepVisitedForSession,
    markReviewStepVisited: markReviewStepVisitedForSession,
    refreshUsageAccountState,
    getTourDepthSummary
  }
}
