import { useCallback, useMemo, useRef, useState, type SetStateAction } from 'react'
import { useWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import { useWorktreeGitCopyHostId } from '@/lib/workspace/ownership/worktree-git-copy'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { useStore } from 'zustand'
import { getWorktreeOperationStore } from '../../source-control/panel/worktree-operation-store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import type { ChecksPanelHostTarget } from '@/lib/source-control/review/pull-request-tab'
import { selectReviewRepositoryForWorkspace } from '@/store/slices/hosted-review/workspace-review-repository'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { readDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { getWorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { resolveRepoWorktreeLaunchPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { normalizeGlobalWindowsRuntimeDefault } from '../../../../../../shared/execution-host/project-runtime-preference'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import { saveSourceControlAiActionRecipeForTarget } from '../../source-control/ai/recipe-persistence'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import type { PRRefreshErrorType } from '../../../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { GitLabProjectRef } from '../../../../../../shared/gitlab/gitlab-types'
import type { PRCommentsListSelectionClearRequest } from '../comments/pr-comments-list-selection'
import {
  buildChecksPanelGitStatusContextKey,
  type ChecksPanelGitStatusSnapshot
} from '../refresh/checks-panel-git-status-snapshot'
import type { ChecksAgentComposerState, HostedReviewCreationSnapshot } from './panel-state-types'
import { appStoreActions } from '@/store/actions'

const EMPTY_CHECKS: PRCheckDetail[] = []
const EMPTY_COMMENTS: PRComment[] = []

export type { ChecksPanelHostTarget }

export function useChecksPanelControllerState(target: ChecksPanelHostTarget) {
  const { rightSidebarOpen, rightSidebarTab, isPanelVisible, activeWorktree, activeWorktreeId } =
    target
  const repo = useAppStore((s) => selectReviewRepositoryForWorkspace(s, activeWorktree))
  const activeConnectionId = activeWorktreeId
    ? (getConnectionId(activeWorktreeId) ?? repo?.connectionId ?? null)
    : null
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const updateRepo = appStoreActions.updateRepo
  const fetchPRForBranch = appStoreActions.fetchPRForBranch
  const fetchHostedReviewForBranch = appStoreActions.fetchHostedReviewForBranch
  const expireGitHubPRRefreshState = appStoreActions.expireGitHubPRRefreshState
  const getHostedReviewCreationEligibility = appStoreActions.getHostedReviewCreationEligibility
  const createHostedReview = appStoreActions.createHostedReview
  const createStackedHostedReview = appStoreActions.createStackedHostedReview
  const enqueueGitHubPRRefresh = appStoreActions.enqueueGitHubPRRefresh
  const statusWorktreeId = activeWorktreeId || null
  const conflictOperation =
    useAppStoreEntry('gitConflictOperationByWorktree', statusWorktreeId) ?? 'unknown'
  const gitStatusInvalidation = useAppStoreEntry('gitStatusByWorktree', statusWorktreeId)
  const remoteStatusInvalidation = useAppStoreEntry('remoteStatusesByWorktree', statusWorktreeId)
  const isRemoteOperationActive = useAppStoreKey('isRemoteOperationActive')
  const pushBranch = appStoreActions.pushBranch
  const syncBranch = appStoreActions.syncBranch
  const pullBranch = appStoreActions.pullBranch
  const fetchUpstreamStatus = appStoreActions.fetchUpstreamStatus
  const setRightSidebarOpen = appStoreActions.setRightSidebarOpen
  const setRightSidebarTab = appStoreActions.setRightSidebarTab
  const updateWorktreeMeta = appStoreActions.updateWorktreeMeta
  const updateWorktreeGitIdentity = appStoreActions.updateWorktreeGitIdentity
  const openModal = appStoreActions.openModal

  const fetchPRChecks = appStoreActions.fetchPRChecks
  const fetchPRCheckDetails = appStoreActions.fetchPRCheckDetails
  const fetchPRComments = appStoreActions.readPRComments
  const addPRConversationComment = appStoreActions.addPRConversationComment
  const addPRReviewCommentReply = appStoreActions.addPRReviewCommentReply
  const setPRCommentReaction = appStoreActions.setPRCommentReaction
  const resolveReviewThread = appStoreActions.resolveReviewThread
  const detectedAgentIds = useAppStore((s) =>
    activeWorktreeId ? readDetectedAgentsForWorktree(s, activeWorktreeId) : s.detectedAgentIds
  )

  const [checksState, setChecksState] = useState<PRCheckDetail[] | null>(null)
  const checks = checksState ?? EMPTY_CHECKS
  // The GitLab parent pipeline from the same reply as its jobs; every other checks write clears it.
  const [gitLabPipelineCheck, setGitLabPipelineCheck] = useState<PRCheckDetail | null>(null)
  // Distinguish failed reads from No checks configured.
  const [checksError, setChecksError] = useState<string | null>(null)
  const setChecks = useCallback(
    (next: PRCheckDetail[] | null, pipelineCheck: PRCheckDetail | null = null) => {
      setChecksError(null)
      setChecksState(next)
      setGitLabPipelineCheck(pipelineCheck)
    },
    []
  )
  const [checksLoading, setChecksLoading] = useState(false)
  const [{ data: commentsState, error: commentsError }, setCommentsRead] = useState<{
    data: PRComment[] | null | undefined
    error: string | null
  }>({ data: undefined, error: null })
  const comments = commentsState ?? EMPTY_COMMENTS
  const setCommentsError = useCallback((error: string | null) => {
    setCommentsRead((current) => (current.error === error ? current : { ...current, error }))
  }, [])
  const setComments = useCallback((next: SetStateAction<PRComment[]> | null | undefined) => {
    setCommentsRead((current) => {
      if (typeof next !== 'function') {
        return current.data === next && current.error === null
          ? current
          : { data: next, error: null }
      }
      const data = next(current.data ?? EMPTY_COMMENTS)
      return current.data == null && data.length === 0 ? current : { data, error: null }
    })
  }, [])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const commentsRef = useRef<PRComment[]>([])
  const [commentsSelectionClearRequest, setCommentsSelectionClearRequest] =
    useState<PRCommentsListSelectionClearRequest | null>(null)
  const commentsSelectionClearTokenRef = useRef(0)
  const [emptyRefreshing, setEmptyRefreshing] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const refreshInFlightRef = useRef(false)
  const [conflictDetailsRefreshing, setConflictDetailsRefreshing] = useState(false)
  const createPrInFlightRef = useRef<string | null>(null)
  const [isCreatingPr, setIsCreatingPr] = useState(false)
  const [createPrError, setCreatePrError] = useState<string | null>(null)
  const [isPublishingBranch, setIsPublishingBranch] = useState(false)
  const [isSyncingBranch, setIsSyncingBranch] = useState(false)
  const isResolvingConflictsWithAI = false
  const [isFixingChecksWithAI, setIsFixingChecksWithAI] = useState(false)
  const [agentComposerState, setAgentComposerState] = useState<ChecksAgentComposerState | null>(
    null
  )
  // Submit-after-ready outlives dialog close; retain the payload until launch acceptance.
  const pendingCommentResolutionRef = useRef<NonNullable<
    ChecksAgentComposerState['commentResolution']
  > | null>(null)
  // Park accepted payloads through panel churn; posting still waits for successful prompt delivery.
  const claimedCommentResolutionRef = useRef<NonNullable<
    ChecksAgentComposerState['commentResolution']
  > | null>(null)
  const commentResolutionLaunchAcceptedRef = useRef(false)
  // Block duplicate fixing replies while the first launch/ack is pending.
  const [commentResolutionAckBusy, setCommentResolutionAckBusy] = useState(false)
  const commentResolutionAckBusyRef = useRef(false)
  const setCommentResolutionAckBusyNow = useCallback((busy: boolean): void => {
    commentResolutionAckBusyRef.current = busy
    setCommentResolutionAckBusy(busy)
  }, [])
  const [hostedReviewCreationSnapshot, setHostedReviewCreationSnapshot] =
    useState<HostedReviewCreationSnapshot | null>(null)
  // Retain hard errors until qualifying eligibility clears them so retries cannot reenable Create.
  const [hardRefreshError, setHardRefreshError] = useState<{
    observedAt: number
    errorType: PRRefreshErrorType
    contextKey: string
  } | null>(null)
  const [gitStatusSnapshot, setGitStatusSnapshot] = useState<ChecksPanelGitStatusSnapshot | null>(
    null
  )
  // Name failed snapshot probes so the empty state cannot remain Checking branch status indefinitely.
  const [gitStatusProbeErrorContextKey, setGitStatusProbeErrorContextKey] = useState<string | null>(
    null
  )
  const [gitStatusRefreshNonce, setGitStatusRefreshNonce] = useState(0)
  // Manual retry must rerun eligibility even without Git changes, for example after fixing authentication.
  const [eligibilityRefreshNonce, setEligibilityRefreshNonce] = useState(0)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [titleSaving, setTitleSaving] = useState(false)
  const titleInputRef = useRef<HTMLTextAreaElement>(null)
  const titleInputFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollIntervalRef = useRef(30_000) // start at 30s, backs off to 120s
  const mountedRef = useMountedRef()
  const confirm = useConfirmationDialog()
  const prevChecksRef = useRef<string>('')
  // Fork MR pipelines live in the source project; fetch job traces from the MR project rather than the repo remote.
  const gitLabProjectRefRef = useRef<GitLabProjectRef | null>(null)
  const conflictSummaryRefreshKeyRef = useRef<string | null>(null)
  commentsRef.current = comments
  const prGenerationRecords = useAppStoreKey('pullRequestGenerationRecords')
  const allocatePullRequestGenerationRequestId =
    appStoreActions.allocatePullRequestGenerationRequestId
  const setPullRequestGenerationRecord = appStoreActions.setPullRequestGenerationRecord
  const updatePullRequestGenerationRecord = appStoreActions.updatePullRequestGenerationRecord

  const saveLaunchActionDefault = useCallback(
    async (
      target: SourceControlAiWriteTarget,
      actionId: SourceControlLaunchActionId,
      recipe: SourceControlActionRecipe
    ): Promise<void> => {
      await saveSourceControlAiActionRecipeForTarget({
        getStoreState: useAppStore.getState,
        updateSettings: updateSettingsOrThrow,
        updateRepo,
        target,
        actionId,
        recipe
      })
    },
    [updateRepo, updateSettingsOrThrow]
  )
  const asyncResultKeyRef = useRef<string>('')
  const refreshRequestKeyRef = useRef<string | null>(null)
  const refreshContextKeyRef = useRef<string | null>(null)
  const gitStatusSnapshotRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const gitIdentityDisplay = activeWorktree ? getWorktreeGitIdentityDisplay(activeWorktree) : null
  const detachedHeadDisplay = gitIdentityDisplay?.kind === 'detached' ? gitIdentityDisplay : null
  const branch = gitIdentityDisplay?.kind === 'branch' ? gitIdentityDisplay.branchName : ''
  const activeWorktreePath = activeWorktree?.path ?? null
  const activeWorktreePushTarget = activeWorktree?.pushTarget ?? null
  // Quote for the workspace owner's OS, where the agent actually runs (#27971).
  const activeSourceControlLaunchPlatform =
    activeWorktree && repo
      ? resolveRepoWorktreeLaunchPlatform(
          useAppStore.getState(),
          readRuntimeStatuses(),
          repo,
          activeWorktree
        )
      : undefined
  const runtimeEnvironmentId = useAppStore((s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, activeWorktreeId)
  )
  const ownerSettings = useMemo<AppState['settings']>(
    () =>
      !settings
        ? settings
        : runtimeEnvironmentId
          ? { ...settings, activeRuntimeEnvironmentId: runtimeEnvironmentId }
          : { ...settings, activeRuntimeEnvironmentId: null },
    [runtimeEnvironmentId, settings]
  )
  // Route Git by workspace ownership rather than focused server.
  const ownerTarget = useWorktreeGitOwnerTarget(activeWorktreeId)
  const ownerCopyHostId = useWorktreeGitCopyHostId(activeWorktreeId)
  // Read-only view of Source Control's record for this copy; Source Control owns marker retirement.
  const orcaRebase = useStore(
    getWorktreeOperationStore(activeWorktreeId, ownerCopyHostId, activeWorktree?.instanceId),
    (s) => s.orcaRebase
  )
  const repoConnectionId = repo?.connectionId?.trim() || null
  // Separate local host/WSL distros; remote IDs already scope SSH/runtime contexts.
  const localExecutionScope = useMemo<string | null>(() => {
    if (runtimeEnvironmentId != null || repoConnectionId != null) {
      return null
    }
    const localRuntime = normalizeGlobalWindowsRuntimeDefault(settings?.localWindowsRuntimeDefault)
    return localRuntime.kind === 'wsl' ? `wsl:${localRuntime.distro ?? ''}` : 'host'
  }, [runtimeEnvironmentId, repoConnectionId, settings?.localWindowsRuntimeDefault])
  const sshConnectionStatus = useAppStoreKey('sshConnectionStates', (sshConnectionStates) =>
    repoConnectionId ? sshConnectionStates.get(repoConnectionId)?.status : undefined
  )
  const panelContextKey = buildChecksPanelGitStatusContextKey({
    repoId: repo?.id,
    worktreeId: activeWorktreeId,
    worktreePath: activeWorktreePath,
    branch,
    linkedGitHubPR: activeWorktree?.linkedPR ?? null,
    linkedGitLabMR: activeWorktree?.linkedGitLabMR ?? null,
    linkedBitbucketPR: activeWorktree?.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: activeWorktree?.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: activeWorktree?.linkedGiteaPR ?? null,
    runtimeEnvironmentId,
    repoConnectionId,
    localExecutionScope,
    pushTarget: activeWorktreePushTarget
  })
  const panelContextKeyRef = useRef(panelContextKey)
  panelContextKeyRef.current = panelContextKey
  return {
    rightSidebarOpen,
    rightSidebarTab,
    isPanelVisible,
    activeWorktree,
    activeWorktreeId,
    repo,
    activeConnectionId,
    settings,
    updateSettings,
    updateRepo,
    fetchPRForBranch,
    fetchHostedReviewForBranch,
    expireGitHubPRRefreshState,
    getHostedReviewCreationEligibility,
    createHostedReview,
    createStackedHostedReview,
    enqueueGitHubPRRefresh,
    conflictOperation,
    gitStatusInvalidation,
    remoteStatusInvalidation,
    isRemoteOperationActive,
    pushBranch,
    syncBranch,
    pullBranch,
    fetchUpstreamStatus,
    setRightSidebarOpen,
    setRightSidebarTab,
    updateWorktreeMeta,
    updateWorktreeGitIdentity,
    openModal,
    fetchPRChecks,
    fetchPRCheckDetails,
    fetchPRComments,
    addPRConversationComment,
    addPRReviewCommentReply,
    setPRCommentReaction,
    resolveReviewThread,
    detectedAgentIds,
    checks,
    checksLoaded: checksState !== null,
    gitLabPipelineCheck,
    setChecks,
    checksLoading,
    setChecksLoading,
    checksError,
    setChecksError,
    comments,
    commentsLoaded: commentsState != null,
    commentsUnavailable: commentsState === null,
    setComments,
    commentsError,
    setCommentsError,
    commentsLoading,
    setCommentsLoading,
    commentsRef,
    commentsSelectionClearRequest,
    setCommentsSelectionClearRequest,
    commentsSelectionClearTokenRef,
    emptyRefreshing,
    setEmptyRefreshing,
    isRefreshing,
    setIsRefreshing,
    refreshInFlightRef,
    conflictDetailsRefreshing,
    setConflictDetailsRefreshing,
    createPrInFlightRef,
    isCreatingPr,
    setIsCreatingPr,
    createPrError,
    setCreatePrError,
    isPublishingBranch,
    setIsPublishingBranch,
    isSyncingBranch,
    setIsSyncingBranch,
    isResolvingConflictsWithAI,
    isFixingChecksWithAI,
    setIsFixingChecksWithAI,
    agentComposerState,
    setAgentComposerState,
    pendingCommentResolutionRef,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    commentResolutionAckBusy,
    commentResolutionAckBusyRef,
    setCommentResolutionAckBusyNow,
    hostedReviewCreationSnapshot,
    setHostedReviewCreationSnapshot,
    hardRefreshError,
    setHardRefreshError,
    gitStatusSnapshot,
    setGitStatusSnapshot,
    gitStatusProbeErrorContextKey,
    setGitStatusProbeErrorContextKey,
    gitStatusRefreshNonce,
    setGitStatusRefreshNonce,
    eligibilityRefreshNonce,
    setEligibilityRefreshNonce,
    editingTitle,
    setEditingTitle,
    titleDraft,
    setTitleDraft,
    titleSaving,
    setTitleSaving,
    titleInputRef,
    titleInputFocusTimerRef,
    pollIntervalRef,
    mountedRef,
    confirm,
    prevChecksRef,
    gitLabProjectRefRef,
    conflictSummaryRefreshKeyRef,
    prGenerationRecords,
    allocatePullRequestGenerationRequestId,
    setPullRequestGenerationRecord,
    updatePullRequestGenerationRecord,
    saveLaunchActionDefault,
    asyncResultKeyRef,
    refreshRequestKeyRef,
    refreshContextKeyRef,
    gitStatusSnapshotRetryTimerRef,
    gitIdentityDisplay,
    detachedHeadDisplay,
    branch,
    activeWorktreePath,
    activeWorktreePushTarget,
    activeSourceControlLaunchPlatform,
    runtimeEnvironmentId,
    ownerSettings,
    ownerTarget,
    ownerCopyHostId,
    orcaRebase,
    repoConnectionId,
    localExecutionScope,
    sshConnectionStatus,
    panelContextKey,
    panelContextKeyRef
  }
}

export type ChecksPanelControllerState = ReturnType<typeof useChecksPanelControllerState>
