import { useCallback, useMemo, useRef, useState } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useForceReconnect } from '../transport/connection/host-client-hooks'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import { getWorktreeLabel } from '../worktree/row-presentation/worktree-label'
import { workspaceDraftRowKey } from '../drafts/durable-draft-rows'
import { useDurableDraftField } from '../drafts/durable-draft-fields'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { shownDiscardHead, useMobileGitRequests } from './git/use-mobile-git-requests'
import { withStagingMoves } from './changes/staging-moves'
import { useStagingQueue } from './changes/use-staging-queue'
import { useLostBranchWork } from './changes/use-lost-branch-work'
import { useMobileSourceControlLoaders } from './changes/use-mobile-source-control-loaders'
import { useStoppedSyncUpstream } from './changes/use-stopped-sync-upstream'
import { useReviewDiffReadAhead } from './review/diff-loading/use-review-diff-read-ahead'
import { useMobileSourceControlOpeners } from './panel/use-mobile-source-control-openers'
import type { MobileSourceControlPrimaryActionArgs } from './workflows/mobile-source-control-primary-action'
import { useMobileSourceControlSections } from './changes/mobile-source-control-sections'
import { useMobileSourceControlRunners } from './workflows/use-mobile-source-control-runners'
import { useMobileSourceControlCreatePrAction } from './review/creation/use-mobile-source-control-create-pr-action'
import { useKeyboardOcclusion as useMobileSourceControlKeyboardLift } from '../platform/keyboard/keyboard-occlusion'
import type { RuntimeGitLocalBranches } from '#shared/worktree/catalog/runtime-worktree-contracts'
import {
  buildMobileBranchCompareSection,
  canOpenMobileBranchCompareDiff
} from './branches/mobile-branch-compare'

import {
  countUnstagedEntries,
  getStageablePaths,
  getUnstageablePaths
} from './changes/mobile-git-status'
import type { MobileGitStatusEntry } from './git/git-status-reply-schema'
import { getMobileCommitFailureStagedEntries } from './commits/mobile-commit-failure-recovery'
import { useMobileSourceControlCommitFailure } from './commits/use-mobile-source-control-commit-failure'
import { useMobileSourceControlAiEnabled } from './commits/use-mobile-source-control-ai-enabled'
import { useSentCommit } from './commits/use-sent-commit'
import {
  buildMobileGitStatusEntryViews,
  formatBranchLabel,
  type MobileBranchEntryView
} from './changes/mobile-source-control-screen-state'
import { useActionError } from '../query/offline-refusal'

type MobileSourceControlStateParams = {
  hostId: string
  worktreeId: string
  name: string
  onOpenHistory?: () => void
  onCreatePr?: () => void
}

export function useMobileSourceControlState(params: MobileSourceControlStateParams) {
  const t = useMobileTranslation()
  const { hostId, worktreeId, name, onOpenHistory, onCreatePr } = params
  const insets = useSafeAreaInsets()
  const { client, state: connState } = useWorkspaceClient(hostId)
  const forceReconnect = useForceReconnect()
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const executionHost = useWorkspaceExecutionHost()
  const commitDraftScope = { hostId, executionHost, worktreeId }
  // The message waits through leaving the screen and the app being killed; a commit clears it.
  const commitDraftKey = workspaceDraftRowKey('commit', commitDraftScope, '')
  const sentCommitDraftKey = workspaceDraftRowKey('commit', commitDraftScope, 'sent')
  const [commitMessage, setCommitMessage] = useDurableDraftField(commitDraftKey, 'message')
  const [generatingMessage, setGeneratingMessage] = useState(false)
  const [showBranchPicker, setShowBranchPicker] = useState(false)
  const [localBranches, setLocalBranches] = useState<RuntimeGitLocalBranches | null>(null)
  const [localBranchesError, setLocalBranchesError] = useState<string | null>(null)
  const [createdPr, setCreatedPr] = useState<{
    url: string
    warning: string | null
    existing: boolean
  } | null>(null)
  const [discardTarget, setDiscard] = useState<{
    path: string
    shownHead: string | undefined
  } | null>(null)
  const [showActionSheet, setShowActionSheet] = useState(false)
  const [workflowError, setWorkflowError] = useActionError(connState === 'connected')
  const staging = useStagingQueue(hostId, client, worktreeId)
  const { clearFailure: clearStagingFailure } = staging
  const keyboardLift = useMobileSourceControlKeyboardLift()
  const busyActionRef = useRef<string | null>(null)
  const worktreeLabel = getWorktreeLabel(name, worktreeId, t)
  const statusIdentityKey = `${hostId}\0${worktreeId}`
  const { commitFailureRecovery, commitFailureRecoveryAction, recordCommitFailure } =
    useMobileSourceControlCommitFailure({ client, connState, worktreeId, worktreeLabel })
  const clearCommitFailureRecovery = useCallback(() => {
    recordCommitFailure(null)
  }, [recordCommitFailure])

  const loaders = useMobileSourceControlLoaders({
    hostId,
    client,
    connState,
    statusIdentityKey,
    worktreeId,
    // A refused file's error waits to be seen: only a new action clears it.
    setActionError: setWorkflowError,
    onStatusLoadSuccess: clearCommitFailureRecovery
  })
  const { screenState, branchCompareState, mountedRef, setRootRef, loadStatus, settings } = loaders
  const commitMessageAiEnabled = useMobileSourceControlAiEnabled({
    hostId,
    client,
    connState,
    worktreeId,
    executionHost,
    hostEnabled: settings.sourceControlAiEnabled
  })

  const { router, openDiffForFile } = useMobileSourceControlOpeners({ hostId, worktreeId, name })
  const readDiffAhead = useReviewDiffReadAhead(hostId, client, connState, worktreeId)

  const readStatus = screenState.kind === 'ready' ? screenState.status : null
  const status = useMemo(
    () =>
      readStatus && staging.moves.length > 0
        ? { ...readStatus, entries: withStagingMoves(readStatus.entries, staging.moves) }
        : readStatus,
    [readStatus, staging.moves]
  )
  const shownHead = shownDiscardHead(readStatus)
  const setDiscardTarget = useCallback(
    (item: MobileGitStatusEntry | null) => setDiscard(item && { path: item.path, shownHead }),
    [shownHead]
  )
  const noteLostWork = useLostBranchWork(status, loaders.statusReadAt, setWorkflowError)
  const setActionError = useCallback(
    (next: string | null, lostAction?: string) => {
      setWorkflowError(next)
      clearStagingFailure()
      noteLostWork(lostAction ?? null)
    },
    [clearStagingFailure, noteLostWork, setWorkflowError]
  )
  const dismissActionError = useCallback(() => setActionError(null), [setActionError])
  // Kept apart from `status`: Create PR prepares from the plain status and must not act on this.
  const { heldUpstreamStatus, heldUpstreamPending, keepStoppedSync } = useStoppedSyncUpstream({
    hostId,
    client,
    target: { exec: executionHost ?? 'local', worktree: worktreeId },
    scope: `${statusIdentityKey}\0${executionHost ?? 'local'}`,
    status,
    statusReadAt: loaders.statusReadAt,
    statusFetching: loaders.refreshing,
    subscribed: loaders.focused,
    actionRunning: busyAction !== null
  })
  const entries = status?.entries ?? []
  const derivedEntries = useMemo(() => buildMobileGitStatusEntryViews(entries), [entries])
  const sections = useMobileSourceControlSections(derivedEntries, settings.groupOrder)
  const branchCompareResult = branchCompareState.kind === 'ready' ? branchCompareState.result : null
  const branchCompareSection = useMemo(
    () => buildMobileBranchCompareSection(branchCompareResult?.entries ?? [], t),
    [branchCompareResult, t]
  )
  const branchCompareCanOpen = branchCompareResult
    ? canOpenMobileBranchCompareDiff(branchCompareResult.summary)
    : false
  const branchEntries = useMemo<MobileBranchEntryView[]>(
    () =>
      (branchCompareSection?.data ?? []).map((entry) => ({
        ...entry,
        canOpen: branchCompareCanOpen
      })),
    [branchCompareCanOpen, branchCompareSection]
  )
  const shouldShowBranchCompareSection =
    branchEntries.length > 0 ||
    branchCompareState.kind === 'loading' ||
    branchCompareState.kind === 'error' ||
    (branchCompareResult !== null && branchCompareResult.summary.status !== 'ready')
  const hasVisibleChanges = sections.length > 0 || shouldShowBranchCompareSection
  const stageablePaths = useMemo(() => getStageablePaths(entries), [entries])
  const unstageablePaths = useMemo(() => getUnstageablePaths(entries), [entries])
  const stagedEntriesForRecovery = useMemo(
    () => getMobileCommitFailureStagedEntries(entries),
    [entries]
  )
  const stagedCount = stagedEntriesForRecovery.length
  const unstagedCount = useMemo(() => countUnstagedEntries(entries), [entries])
  const hasUnresolvedConflicts = useMemo(
    () => entries.some((entry) => entry.conflictStatus === 'unresolved'),
    [entries]
  )
  const branchLabel = formatBranchLabel(status?.branch, status?.head, t)
  const upstream = status?.upstreamStatus
  const upstreamKnown = upstream !== undefined

  const gitRequests = useMobileGitRequests({
    client,
    connState,
    worktreeId,
    onSyncStopped: keepStoppedSync,
    onRemoteRefsMoved: loaders.markCompareStale
  })
  const { sendGitRequest, runGitSyncSteps } = gitRequests
  const { sentCommit, sendCommitRequest, recoverCommitRequest } = useSentCommit(
    { sentKey: sentCommitDraftKey, messageKey: commitDraftKey },
    gitRequests
  )

  const runners = useMobileSourceControlRunners({
    client,
    hostId,
    worktreeId,
    status,
    commitMessage,
    stagedEntries: stagedEntriesForRecovery,
    generatingMessage,
    staging,
    router,
    sendGitRequest,
    sendCommitRequest,
    recoverCommitRequest,
    unansweredCommit: client && connState === 'connected' && status ? sentCommit : null,
    runGitSyncSteps,
    loadStatus,
    mountedRef,
    busyActionRef,
    setBusyAction,
    setActionError,
    setWorkflowError,
    setCommitMessage,
    setGeneratingMessage,
    setShowActionSheet,
    setLocalBranches,
    setLocalBranchesError,
    setShowBranchPicker,
    recordCommitFailure,
    onOpenHistory,
    onCreatePr
  })
  // The panel adds the branch's review before building the action, so only the inputs live here.
  const primaryActionArgs = useMemo(
    (): MobileSourceControlPrimaryActionArgs => ({
      status,
      hasUnresolvedConflicts,
      stageablePaths,
      stagedCount,
      unstagedCount,
      commitMessage,
      busyAction,
      branchCompareResult,
      handlers: {
        commit: runners.commit,
        stageAll: runners.stageAll,
        runActionSheetGitSequence: runners.runActionSheetGitSequence,
        runActionSheetGitSync: runners.runActionSheetGitSync
      }
    }),
    [
      branchCompareResult,
      busyAction,
      commitMessage,
      hasUnresolvedConflicts,
      runners.commit,
      runners.runActionSheetGitSequence,
      runners.runActionSheetGitSync,
      runners.stageAll,
      stageablePaths,
      stagedCount,
      status,
      unstagedCount
    ]
  )
  const createPrAction = useMobileSourceControlCreatePrAction({
    client,
    connState,
    hostId,
    worktreeId,
    commitArea: primaryActionArgs,
    createPr: runners.createPr
  })

  return {
    client,
    connState,
    forceReconnect,
    insets,
    router,
    setRootRef,
    // A failed read names no branch or commit, so the workspace's own name stays.
    worktreeLabel:
      status && !(status.readError && !status.branch && !status.head) ? branchLabel : worktreeLabel,
    screenState,
    rowsReadAt: loaders.rowsReadAt,
    branchCompareState,
    busyAction,
    commitMessage,
    setCommitMessage,
    generatingMessage,
    commitMessageAiEnabled,
    showBranchPicker,
    setShowBranchPicker,
    localBranches,
    localBranchesError,
    createdPr,
    setCreatedPr,
    discardTarget,
    setDiscardTarget,
    showActionSheet,
    setShowActionSheet,
    actionError: workflowError ?? staging.failureText,
    actionErrorLead: workflowError === null ? staging.failureLead : null,
    dismissActionError,
    stagingFailure: staging.failure,
    commitFailureRecovery,
    commitFailureRecoveryAction,
    keyboardLift,
    status,
    folderProject: loaders.folderProject,
    sections,
    branchCompareResult,
    commitCount: loaders.commitCount,
    markCompareStale: loaders.markCompareStale,
    branchEntries,
    shouldShowBranchCompareSection,
    hasVisibleChanges,
    stageablePaths,
    unstageablePaths,
    stagedCount,
    unstagedCount,
    branchLabel,
    upstreamKnown,
    primaryActionArgs,
    heldUpstreamStatus,
    heldUpstreamPending,
    createPrAction,
    loadStatus,
    rebaseBaseRef: loaders.rebaseBaseRef,
    baseReview: loaders.baseReview,
    refreshing: loaders.refreshing,
    openDiffForFile,
    readDiffAhead,
    ...runners
  }
}

export type MobileSourceControlState = ReturnType<typeof useMobileSourceControlState>
