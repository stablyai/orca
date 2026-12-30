import { useCallback, useMemo, useReducer, useState } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { DiffComment } from '../../../../src/shared/file-review/diff-comment-types'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { getWorktreeLabel } from '../../worktree/row-presentation/worktree-label'
import { getUnsentMobileDiffComments } from './review-notes/mobile-diff-comment-edit'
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
import type { LineRange } from './diff-screen/MobileDiffReviewLines'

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
  /** Null on the page, where the shell owns the connection. */
  onReconnect: ((hostId: string) => void | Promise<void>) | null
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
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const staging = useStagingQueue(hostId, client, worktreeId)
  const worktreeLabel = getWorktreeLabel(name, worktreeId, t)
  const { screenState, setScreenState, statusRevision, target, loadReviewData } =
    useMobileDiffReviewSnapshot({
      client,
      connState,
      hostId,
      worktreeId,
      commitOid,
      filter,
      setActionError
    })

  // Use git.status for PR head identity; branchCompare’s base ref is not the head.
  const prSidebarBranch = screenState.kind === 'ready' ? (screenState.status.branch ?? null) : null
  const prSidebarHeadSha =
    screenState.kind === 'ready'
      ? (screenState.status.head ?? screenState.branchCompare?.summary.headOid ?? null)
      : null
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
    screenState,
    prSidebar,
    setActionError
  })

  const queue = useMemo(() => {
    if (screenState.kind !== 'ready') {
      return []
    }
    const branchEntries =
      screenState.branchCompare && canOpenMobileBranchCompareDiff(screenState.branchCompare.summary)
        ? (screenState.branchCompare.entries ?? [])
        : []
    const built = buildMobileDiffReviewQueue({
      worktreeId,
      statusEntries: withStagingMoves(screenState.status.entries, staging.moves),
      branchEntries,
      branchHeadOid: screenState.branchCompare?.summary.headOid,
      branchMergeBase: screenState.branchCompare?.summary.mergeBase,
      commitEntries: screenState.commit?.entries,
      comments: screenState.comments,
      reviewState: screenState.reviewState
    })
    return applyViewed(built)
  }, [applyViewed, screenState, staging.moves, worktreeId])

  const filteredQueue = useMemo(() => filterMobileDiffReviewQueue(queue, filter), [filter, queue])
  const notePick = useCallback(() => {
    // A pick made offline is spent, so the reconnect's read stays passive.
    if (client && connState === 'connected') {
      noteUserOpen(reviewDiffOpenKey(worktreeId))
    }
  }, [client, connState, worktreeId])
  const { currentIndex, currentItem, selectIndex, selectKey, moveSelection } =
    useMobileDiffReviewSelection(filteredQueue, initialTarget, notePick)
  const reviewedCount = useMemo(
    () => filteredQueue.filter((item) => item.isReviewed).length,
    [filteredQueue]
  )
  const unsentComments =
    screenState.kind === 'ready' ? getUnsentMobileDiffComments(screenState.comments) : []

  const diffState = useMobileDiffReviewDiffLoading({
    hostId,
    client,
    connState,
    target,
    currentItem,
    filteredQueue,
    currentIndex,
    screenState,
    statusRevision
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

  // Lines picked in the loaded diff; another file or a reload of this one starts with none.
  const loadedLines = diffState.kind === 'ready' ? diffState.lines : null
  const [selection, setSelection] = useState<{ lines: object; range: LineRange } | null>(null)
  const lineSelection =
    selection !== null && selection.lines === loadedLines ? selection.range : null
  const selectLines = useCallback(
    (range: LineRange | null) =>
      setSelection(range && loadedLines ? { lines: loadedLines, range } : null),
    [loadedLines]
  )
  // A send that settles late clears only the lines it was about, never a pick made since.
  const clearLines = useCallback(
    (range: LineRange) =>
      setSelection((current) =>
        current?.range.startLine === range.startLine && current.range.line === range.line
          ? null
          : current
      ),
    []
  )

  const comments = screenState.kind === 'ready' ? screenState.comments : NO_COMMENTS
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
    currentItem,
    readUnstagedDiffContentId,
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
    actionError: actionError ?? staging.failureText,
    actionErrorLead: actionError === null ? staging.failureLead : null,
    dismissActionError: () => {
      setActionError(null)
      staging.clearFailure()
    },
    busyAction,
    commentsByLine,
    composerBody,
    currentIndex,
    currentItem,
    diffState,
    fileNotes: commentsByLine.get(0) ?? [],
    lineSelection,
    selectLines,
    clearLines,
    filter,
    filteredQueue,
    queue,
    reviewedCount,
    screenState,
    setComposerBody,
    sheet: sheets.requested,
    staleCommentIds,
    unsentComments,
    worktreeLabel
  }
}
