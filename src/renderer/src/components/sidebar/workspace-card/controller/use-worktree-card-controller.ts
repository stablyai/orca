import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { CardThreads } from '../../threads/unified/unified-threads-store'
import { useCallback, useState } from 'react'
import { useWorkspaceReferenceDetails } from '../review/use-workspace-reference-details'
import { getReadonlyWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { summarizeWorkspaceReviewChecks } from '../../../../../../shared/workspace-attachments/workspace-review-checks'
import { canShowWorkspaceDeleteQuickAction } from '../../workspace-actions/deletion/workspace-delete-quick-action'
import { useWorktreeCardDetailsHoverControl } from '../details/worktree-card-details-hover-state'
import { projectNamePlacement, type ResolvedWorktreeCardProps } from './worktree-card-model'
import { useWorktreeCardActivationActions } from './use-worktree-card-activation-actions'
import { useWorktreeCardFoundation } from './use-worktree-card-foundation'
import { useWorktreeCardLifecycleEffects } from './use-worktree-card-lifecycle-effects'
import { useWorktreeCardLinkedDetails } from '../details/use-worktree-card-linked-details'
import { useWorktreeCardReviewDetails } from '../details/use-worktree-card-review-details'
import { useWorktreeCardSecondaryDetails } from '../details/use-worktree-card-secondary-details'
import { useWorktreeCardWorkspaceActions } from './use-worktree-card-workspace-actions'
import { useAutoNameFailure } from '../identity/use-auto-name-failure'

export function useWorktreeCardController(
  props: ResolvedWorktreeCardProps & {
    /** A standalone preview has no visible row metadata to refresh before the pointer settles. */
    previewDetailsWanted?: boolean
  }
) {
  const { worktree, repo, compactLine, renameRowKey } = props
  const isWindowMarker = Boolean(props.windowMarkerOwnerKey || props.windowMarkerLabel)
  const effectiveIsActive = isWindowMarker ? false : props.isActive
  const effectiveIsActiveSurface = isWindowMarker ? false : props.isActiveSurface
  const foundation = useWorktreeCardFoundation({ worktree, repo, compactLine, renameRowKey })
  const review = useWorktreeCardReviewDetails({
    worktree,
    repo,
    hasProjectGroups: foundation.hasProjectGroups,
    cardProps: foundation.cardProps,
    newCardStyle: foundation.newCardStyle
  })
  const linked = useWorktreeCardLinkedDetails({
    worktree,
    lineTask: props.lineTask,
    newCardStyle: foundation.newCardStyle,
    deleteState: foundation.deleteState,
    branch: review.branch,
    issueEntry: review.issueEntry,
    linearIssueEntry: review.linearIssueEntry,
    linearIssueFallbackEntry: review.linearIssueFallbackEntry,
    prDisplay: review.prDisplay
  })

  // A bot's worker line on a disconnected server can't know its live state, so it shows none.
  const showStatus =
    foundation.cardProps.includes('status') && !(compactLine && foundation.isRuntimeDisconnected)
  const {
    issue: showIssue,
    linearIssue: showLinearIssue,
    jiraIssue: showJiraIssue,
    pr: showPR,
    automation: showAutomation,
    cli: showCli,
    comment: showComment,
    ports: showPorts
  } = foundation.cardDetails
  // Why: PR focused (v1) draws the PR in its status lane, so the Status toggle owns its refresh.
  const shouldRefreshHostedReview =
    foundation.newCardStyle && !foundation.newCardStyleV2 ? showStatus : showPR
  const detailsHoverControl = useWorktreeCardDetailsHoverControl()
  // Counted: a card's PR and Linear icon hovers each read reference details while open.
  const [openReferenceHovers, setOpenReferenceHovers] = useState(0)
  const reportReferenceHoverOpen = useCallback(
    (open: boolean) => setOpenReferenceHovers((count) => Math.max(0, count + (open ? 1 : -1))),
    []
  )
  const { previewDetailsWanted } = props
  const hoverDetailsOpen =
    previewDetailsWanted ?? (detailsHoverControl.detailsWanted || openReferenceHovers > 0)
  const { closeHover } = detailsHoverControl
  const { setTitleRenaming: setFoundationTitleRenaming } = foundation
  // The details hover stays mounted (held shut) while renaming; close it so it can't reopen when the rename ends.
  const setTitleRenaming = useCallback(
    (renaming: boolean) => {
      if (renaming) {
        closeHover()
      }
      setFoundationTitleRenaming(renaming)
    },
    [closeHover, setFoundationTitleRenaming]
  )
  const autoNameFailure = useAutoNameFailure({
    worktreeId: worktree.id,
    executionHostId: worktree.hostId,
    error: worktree.firstAgentMessageRenameError || undefined
  })
  const referenceDetails = useWorkspaceReferenceDetails(
    worktree,
    repo,
    review.prDisplay,
    hoverDetailsOpen
  )
  const reviewChecks = summarizeWorkspaceReviewChecks(
    getReadonlyWorkspaceAttachments(worktree),
    referenceDetails
  )

  useWorktreeCardLifecycleEffects({
    worktree,
    repo,
    isFolder: review.isFolder,
    hostedReviewCacheKey: review.hostedReviewCacheKey,
    cachedBranchFallbackGitHubPRNumber: review.cachedBranchFallbackGitHubPRNumber,
    linkedGitLabMR: review.linkedGitLabMR,
    linkedBitbucketPR: review.linkedBitbucketPR,
    linkedAzureDevOpsPR: review.linkedAzureDevOpsPR,
    linkedGiteaPR: review.linkedGiteaPR,
    branch: review.branch,
    fetchHostedReviewForBranch: foundation.fetchHostedReviewForBranch,
    shouldRefreshHostedReview: previewDetailsWanted === undefined && shouldRefreshHostedReview,
    newCardStyle: previewDetailsWanted !== undefined || foundation.newCardStyle,
    hoverDetailsOpen,
    showIssue: previewDetailsWanted ?? showIssue,
    issueCacheKey: review.issueCacheKey,
    fetchIssue: foundation.fetchIssue,
    showLinearIssue: previewDetailsWanted ?? showLinearIssue,
    linearSourceContext: review.linearSourceContext,
    linearWorkspaceId: review.linearWorkspaceId,
    fetchLinearIssue: foundation.fetchLinearIssue
  })

  const activation = useWorktreeCardActivationActions({
    worktree,
    repo,
    affiliateListMode: props.affiliateListMode,
    isWindowMarker,
    onSelectionGesture: props.onSelectionGesture,
    isActive: effectiveIsActive,
    activationRowKey: props.activationRowKey,
    onActivate: props.onActivate,
    onWorktreeCardClick: props.onWorktreeCardClick,
    onImmediateActivate: props.onImmediateActivate,
    isDeleting: linked.isDeleting,
    isSshDisconnected: foundation.isSshDisconnected,
    updateWorktreeMeta: foundation.updateWorktreeMeta,
    setWorkspaceUnreadByUser: foundation.setWorkspaceUnreadByUser
  })

  // Why: delete is destructive, so it only appears while holding Option/Alt, not in the ordinary hover chrome.
  const showDeleteQuickAction =
    !props.affiliateListMode &&
    (!isThreadHomeWorktree(worktree) || review.isThread) &&
    canShowWorkspaceDeleteQuickAction({
      deleteModifierPressed: linked.deleteModifierPressed,
      isDeleting: linked.isDeleting,
      isMainWorktree: worktree.isMainWorktree,
      isRuntimeUnreachable:
        foundation.isRuntimeDisconnected || foundation.isRuntimeKnownUnreachable,
      isRenaming: foundation.titleRenaming
    })
  const workspaceActions = useWorktreeCardWorkspaceActions({
    worktree,
    compactLine,
    lineageChildCount: props.lineageChildCount,
    lineageCollapsed: props.lineageCollapsed,
    onLineageToggle: props.onLineageToggle,
    isMultiSelected: props.isMultiSelected,
    selectedWorktrees: props.selectedWorktrees,
    onCardDragStart: props.onCardDragStart,
    onCardDragEnd: props.onCardDragEnd,
    onContextMenuSelect: props.onContextMenuSelect,
    folderWorkspaceId: review.folderWorkspaceId,
    isDeleting: linked.isDeleting,
    showDeleteQuickAction
  })

  const secondary = useWorktreeCardSecondaryDetails({
    worktree,
    repo,
    statusPrDisplay: props.statusPrDisplay,
    showStatus,
    showIssue,
    showLinearIssue,
    showJiraIssue,
    showPR,
    showAutomation,
    // A line under its bot: the bot's avatar and its worker's CLI mark only repeat the section.
    showCli: showCli && !compactLine,
    showBot: !compactLine,
    showComment,
    showPorts,
    issueDisplay: linked.issueDisplay,
    linearIssue: linked.linearIssue,
    linearIssueDisplay: linked.linearIssueDisplay,
    jiraIssueDisplay: linked.jiraIssueDisplay,
    prDisplay: review.prDisplay,
    linkedGitLabMR: review.linkedGitLabMR,
    linkedBitbucketPR: review.linkedBitbucketPR,
    linkedAzureDevOpsPR: review.linkedAzureDevOpsPR,
    linkedGiteaPR: review.linkedGiteaPR,
    newCardStyle: foundation.newCardStyle,
    newCardStyleV2: foundation.newCardStyleV2,
    compactCards: foundation.compactCards,
    cardDetails: foundation.cardDetails,
    agentActivityDisplayMode: foundation.agentActivityDisplayMode,
    workspacePorts: foundation.workspacePorts,
    openTaskPage: foundation.openTaskPage,
    updateWorktreeMeta: foundation.updateWorktreeMeta,
    settings: foundation.settings
  })

  const titleProjectName =
    foundation.newCardStyle && projectNamePlacement(foundation.settings) === 'title'
      ? props.ungroupedProjectName
      : undefined

  return {
    ...props,
    titleProjectName,
    showProjectNameBadge: !titleProjectName && props.showProjectNameBadge,
    pinnedFolderGroupName: titleProjectName ? undefined : props.pinnedFolderGroupName,
    isActive: effectiveIsActive,
    isActiveSurface: effectiveIsActiveSurface,
    ...foundation,
    ...review,
    ...linked,
    setTitleRenaming,
    detailsHoverControl,
    reportReferenceHoverOpen,
    autoNameFailure,
    referenceDetails,
    reviewChecks,
    showStatus,
    showIssue,
    showLinearIssue,
    showJiraIssue,
    showPR,
    showAutomation,
    showCli,
    showComment,
    showPorts,
    shouldRefreshHostedReview,
    ...activation,
    showDeleteQuickAction,
    ...workspaceActions,
    ...secondary
  }
}

export type WorktreeCardController = ReturnType<typeof useWorktreeCardController> & {
  /** Unified sidebar only: rows this card draws under its agents. */
  threadRows?: CardThreads
  /** Unified sidebar only: this card is one tab of an unnamed thread, `among` how many. Agent rows
   *  beside it speak for the workspace. */
  tab?: {
    tab: Tab
    among: number
    minimalList: boolean
    besideAgents?: boolean
    inSharedFolder?: boolean
  }
}
