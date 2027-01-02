import { useCallback, useMemo, useReducer, useState } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { getWorktreeLabel } from '../../worktree/row-presentation/worktree-label'
import { getUnsentMobileDiffComments } from './review-notes/mobile-diff-comment-edit'
import { newMobileDiffCommentId } from './review-notes/mobile-diff-comments'
import {
  buildMobileDiffReviewQueue,
  filterMobileDiffReviewQueue,
  type MobileDiffReviewQueueFilter
} from './diff-state/mobile-diff-review-queue'
import { useMobileDiffReviewSelection } from './diff-state/use-mobile-diff-review-selection'
import { buildMobileDiffIdentity } from './diff-state/mobile-diff-review-state'
import type { MobileDiffReviewInitialTarget } from './diff-state/mobile-diff-review-positioning'
import { useMobileDiffReviewSnapshot } from './diff-loading/use-mobile-diff-review-snapshot'
import { useMobileDiffReviewDiffLoading } from './diff-loading/use-mobile-diff-review-diff-loading'
import { reviewDiffOpenKey } from './diff-loading/mobile-diff-review-open-intent'
import { noteUserOpen } from '../../query/user-open-intent'
import { withStagingMoves } from '../changes/staging-moves'
import { useStagingQueue } from '../changes/use-staging-queue'
import { canOpenMobileBranchCompareDiff } from '../branches/mobile-branch-compare'
import {
  NO_REVIEW_SHEETS,
  reduceReviewSheets,
  reviewSheetIntents
} from './diff-actions/mobile-diff-review-sheets'
import { useMobileDiffReviewInteractions } from './diff-actions/use-mobile-diff-review-interactions'
import { resolveMobileAgentLaunchAvailability } from '../../session/agent-launch/mobile-agent-launch-availability'
import { useMobilePrSidebarController } from './pull-request/use-mobile-pr-sidebar-controller'
import { useMobileDiffReviewGitHub } from './diff-actions/use-mobile-diff-review-github'
import { mobileDiffReviewThreadsForItem } from './diff-actions/mobile-diff-review-github'
import { mobileDiffReviewNotesForItem } from './review-notes/mobile-diff-review-notes-for-item'
import { useMobileDiffReviewNoteDraft } from './review-notes/use-mobile-diff-review-note-draft'
import { workspaceDraftRowKey } from '../../drafts/durable-draft-rows'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import {
  placePickedLines,
  type LineRange,
  type PickedLines
} from './diff-state/mobile-diff-line-changes'
import { useActionError } from '../../query/offline-refusal'

const NO_COMMENTS: readonly DiffComment[] = []

type ControllerInput = {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  hostStatusPending: boolean
  hostStatusReadable: boolean
  hostId: string
  worktreeId: string
  name: string
  initialFilter: MobileDiffReviewQueueFilter
  initialTarget: MobileDiffReviewInitialTarget | null
  /** Shows this commit's files instead of the worktree's changes. */
  commitOid: string | null
  /** A line of the tapped file to scroll to once, e.g. from a review thread's "Open in diff". */
  initialLine?: number | null
  onOpenSession: () => void
  onReconnect: (hostId: string) => Promise<void>
}

export function useMobileDiffReviewController(input: ControllerInput) {
  const t = useMobileTranslation()
  const {
    client,
    connState,
    hostCapabilities,
    hostStatusPending,
    hostStatusReadable,
    hostId,
    worktreeId,
    name,
    initialFilter,
    initialTarget,
    commitOid,
    initialLine = null,
    onOpenSession,
    onReconnect
  } = input
  const filter = initialFilter
  const [pendingLine, setPendingLine] = useState<number | null>(initialLine)
  const clearScrollToLine = useCallback(() => setPendingLine(null), [])
  const [sheets, dispatchSheets] = useReducer(reduceReviewSheets, NO_REVIEW_SHEETS)
  const sheetIntents = useMemo(() => reviewSheetIntents(dispatchSheets), [])
  const executionHost = useWorkspaceExecutionHost()
  const noteDraft = useMobileDiffReviewNoteDraft({
    draftKey: workspaceDraftRowKey('reviewNote', { hostId, executionHost, worktreeId }, ''),
    openSheet: sheetIntents.openSheet
  })
  const { composerBody, setComposerBody } = noteDraft
  const [actionError, setActionError] = useActionError(connState === 'connected')
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const staging = useStagingQueue(hostId, client, worktreeId)
  const worktreeLabel = getWorktreeLabel(name, worktreeId, t)
  const snapshot = useMobileDiffReviewSnapshot({
    client,
    connState,
    hostId,
    worktreeId,
    commitOid,
    filter,
    setActionError
  })
  const { screenState, setScreenState, review, readAt, target, loadReviewData } = snapshot

  // Use git.status for PR head identity; branchCompare’s base ref is not the head.
  const prSidebarBranch = review?.status.branch ?? null
  const prSidebarHeadSha = review?.status.head ?? review?.branchCompare?.summary.headOid ?? null
  const prSidebar = useMobilePrSidebarController({
    hostId,
    client,
    connState,
    worktreeId,
    branch: prSidebarBranch,
    headSha: prSidebarHeadSha
  })

  const { github, applyViewed, setRemoteViewed, commentOnGitHub } = useMobileDiffReviewGitHub({
    hostId,
    client,
    connState,
    worktreeId,
    filter,
    review,
    prSidebar,
    setActionError
  })

  const queue = useMemo(() => {
    if (!review) {
      return []
    }
    const branchEntries =
      review.branchCompare && canOpenMobileBranchCompareDiff(review.branchCompare.summary)
        ? (review.branchCompare.entries ?? [])
        : []
    const built = buildMobileDiffReviewQueue({
      worktreeId,
      statusEntries: withStagingMoves(review.status.entries, staging.moves),
      branchEntries,
      branchHeadOid: review.branchCompare?.summary.headOid,
      branchMergeBase: review.branchCompare?.summary.mergeBase,
      commitEntries: review.commit?.entries,
      comments: review.comments,
      reviewState: review.reviewState
    })
    return applyViewed(built)
  }, [applyViewed, review, staging.moves, worktreeId])

  const filteredQueue = useMemo(() => filterMobileDiffReviewQueue(queue, filter), [filter, queue])
  const notePick = useCallback(() => {
    // A pick made offline is spent, so the reconnect's read stays passive.
    if (client && connState === 'connected') {
      noteUserOpen(reviewDiffOpenKey(worktreeId))
    }
  }, [client, connState, worktreeId])
  const { currentIndex, currentItem, selectIndex, selectKey, moveSelection } =
    useMobileDiffReviewSelection(
      filteredQueue,
      initialTarget,
      screenState.kind === 'ready',
      notePick
    )
  const reviewedCount = useMemo(
    () => filteredQueue.filter((item) => item.isReviewed).length,
    [filteredQueue]
  )
  const unsentComments =
    screenState.kind === 'ready' ? getUnsentMobileDiffComments(screenState.comments) : []

  const { diffState, readLatestDiff } = useMobileDiffReviewDiffLoading({
    hostId,
    client,
    connState,
    target,
    currentItem,
    filteredQueue,
    currentIndex,
    review,
    statusReadAt: snapshot.statusReadAt
  })

  const unstagedDiffContent = diffState.kind === 'ready' ? diffState.unstagedDiffContent : undefined
  // Hashed lazily, once per fetched text, only when a note needs the id.
  const readUnstagedDiffContentId = useMemo(() => {
    if (!unstagedDiffContent) {
      return undefined
    }
    let contentId: string | undefined
    return () => (contentId ??= buildMobileDiffIdentity(unstagedDiffContent))
  }, [unstagedDiffContent])

  // Lines picked in the loaded diff. They stay picked wherever an agent's edit moves them, until their text is gone.
  const loadedDiff = diffState.kind === 'ready' ? diffState : null
  const [picked, setPicked] = useState<PickedLines | null>(null)
  const lineSelection = useMemo(
    () =>
      picked && picked.itemKey === loadedDiff?.itemKey
        ? placePickedLines(picked, loadedDiff.lines)
        : null,
    [loadedDiff, picked]
  )
  // Gone for good, so an edit that brings the text back does not pick it again.
  if (picked && !lineSelection && picked.itemKey === loadedDiff?.itemKey) {
    setPicked(null)
  }
  const selectLines = useCallback(
    (range: LineRange | null) =>
      setPicked(
        range && loadedDiff
          ? { ...range, itemKey: loadedDiff.itemKey, lines: loadedDiff.lines }
          : null
      ),
    [loadedDiff]
  )
  // A send that settles late clears only the lines it was about, never a pick made since.
  const clearLines = useCallback(
    (sent: PickedLines) => setPicked((current) => (current === sent ? null : current)),
    []
  )

  const comments = review?.comments ?? NO_COMMENTS
  const noteContent =
    diffState.kind === 'too-large' && currentItem?.scope === 'unstaged'
      ? 'too-large'
      : readUnstagedDiffContentId
  const { commentsByLine, staleCommentIds } = useMemo(
    () => mobileDiffReviewNotesForItem(comments, currentItem, noteContent),
    [comments, currentItem, noteContent]
  )

  const interactions = useMobileDiffReviewInteractions({
    client,
    connState,
    hostCapabilities,
    hostId,
    worktreeId,
    screenState,
    branch: review?.status.branch,
    currentItem,
    readUnstagedDiffContentId,
    readLatestDiff,
    queue,
    filteredQueue,
    currentIndex,
    sheet: sheets.requested,
    composerBody,
    setScreenState,
    selectIndex,
    selectKey,
    moveSelection,
    remoteViewed: setRemoteViewed,
    noteDraft,
    staging,
    setActionError,
    setBusyAction,
    sheets: sheetIntents,
    loadReviewData,
    onOpenSession,
    onReconnect
  })

  return {
    hostId,
    ...interactions,
    ...prSidebar,
    // A past commit has no branch context to find its pull request from.
    prSidebarIsGithubRepo: prSidebar.prSidebarIsGithubRepo && commitOid === null,
    prSidebarIsSupportedRepo: prSidebar.prSidebarIsSupportedRepo && commitOid === null,
    ...sheetIntents,
    readAt,
    agentLaunchAvailability: resolveMobileAgentLaunchAvailability({
      hostCapabilities,
      statusPending: hostStatusPending,
      statusReadable: hostStatusReadable
    }),
    client,
    connState,
    worktreeId,
    prSidebarBranch,
    prSidebarHeadSha,
    github,
    // Threads only line up when the local branch is at the PR head; otherwise the file says so.
    ...mobileDiffReviewThreadsForItem(github, currentItem),
    commentOnGitHub,
    // Only the tapped file scrolls to the line, and only until it has.
    scrollToLine:
      pendingLine !== null &&
      initialTarget !== null &&
      currentItem?.filePath === initialTarget.filePath
        ? pendingLine
        : null,
    clearScrollToLine,
    actionError,
    closeActionError: () => setActionError(null),
    stagingError: staging.failureText,
    stagingErrorLead: staging.failureLead,
    closeStagingError: staging.clearFailure,
    busyAction,
    commentsByLine,
    composerBody,
    currentIndex,
    currentItem,
    openingTarget: screenState.kind === 'ready' ? null : initialTarget,
    diffState,
    fileNotes: commentsByLine.get(0) ?? [],
    lineSelection,
    selectLines,
    clearLines,
    commentOnLines: () => {
      if (picked) {
        interactions.openNewNoteSheet({ kind: 'range', picked, noteId: newMobileDiffCommentId() })
        // So the sheet shows early where the lines are now; Send reads again and says what failed.
        void readLatestDiff().catch(() => {})
      }
    },
    filter,
    filteredQueue,
    queue,
    reviewedCount,
    reviewStatus: review?.status,
    screenState,
    setComposerBody,
    sheet: sheets.requested,
    staleCommentIds,
    unsentComments,
    worktreeLabel
  }
}
