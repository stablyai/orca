import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'
import type { ReviewSheet, ReviewSheetIntents } from './mobile-diff-review-sheets'
import type { MobileReviewTerminalTab } from '../terminal-delivery/review-terminal-reply-schema'
import type { MobileDiffReviewNoteDraft } from '../review-notes/use-mobile-diff-review-note-draft'
import { sourceFileDiffOpenRun } from '../../../files/session-documents/mobile-source-file-open-operations'
import { selectOpenedSessionFileTab } from '../diff-state/select-opened-session-file-tab'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import { isRendererUnavailableReply } from '../../../transport/rpc/renderer-unavailable-reply'
import { useMobileDiffReviewCommentActions } from '../review-notes/use-mobile-diff-review-comment-actions'
import { useMobileDiffReviewGitActions } from './use-mobile-diff-review-git-actions'
import { useMobileDiffReviewSendActions } from './use-mobile-diff-review-send-actions'
import { useMobileDiffReviewRangeNote } from '../review-notes/use-mobile-diff-review-range-note'
import { connectionRetryAction } from '../../../transport/connection/connection-retry-action'

type InteractionInput = {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  hostId: string
  worktreeId: string
  screenState: ReviewScreenState
  currentItem: MobileDiffReviewQueueItem | null
  readUnstagedDiffContentId: (() => string) | undefined
  queue: MobileDiffReviewQueueItem[]
  filteredQueue: MobileDiffReviewQueueItem[]
  currentIndex: number
  sheet: ReviewSheet | null
  composerBody: string
  setScreenState: Dispatch<SetStateAction<ReviewScreenState>>
  selectIndex: (index: number) => void
  /** Keeps a file open by key, through the reload that follows a mutation. */
  selectKey: (key: string) => void
  moveSelection: (direction: 'next' | 'previous') => void
  remoteViewed: (item: MobileDiffReviewQueueItem, viewed: boolean) => Promise<boolean> | null
  noteDraft: MobileDiffReviewNoteDraft
  setActionError: Dispatch<SetStateAction<string | null>>
  setBusyAction: Dispatch<SetStateAction<string | null>>
  sheets: ReviewSheetIntents
  loadReviewData: () => Promise<void>
  onOpenSession: () => void
  onReconnect: ((hostId: string) => void | Promise<void>) | null
}

export const SESSION_TABS_UNAVAILABLE_MESSAGE =
  'This host has no desktop to open tabs in. The diff is shown here instead.'

export function useMobileDiffReviewInteractions(input: InteractionInput) {
  const {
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
    sheet,
    composerBody,
    setScreenState,
    selectIndex,
    selectKey,
    moveSelection,
    remoteViewed,
    noteDraft,
    setActionError,
    setBusyAction,
    sheets,
    loadReviewData,
    onOpenSession,
    onReconnect
  } = input

  // Bumped by every file the reader picks, so a slow save or stage never overrides a newer pick.
  const navigationRef = useRef(0)
  // Open in session waits for the desktop's tab; leaving first must not replace the route the user went to.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const {
    clearSavedNote,
    closeComposer,
    deleteComment,
    markReviewed,
    openComposer,
    openEditComposer,
    openNewNoteSheet,
    saveReviewNotes,
    saveComposer,
    toggleItemViewed
  } = useMobileDiffReviewCommentActions({
    client,
    connState,
    worktreeId,
    screenState,
    currentItem,
    readUnstagedDiffContentId,
    queue,
    filteredQueue,
    currentIndex,
    sheet,
    composerBody,
    setScreenState,
    selectIndex,
    navigationRef,
    remoteViewed,
    noteDraft,
    setActionError,
    sheets
  })

  const saveRangeNote = useMobileDiffReviewRangeNote({
    worktreeId,
    screenState,
    currentItem,
    readUnstagedDiffContentId,
    composerBody,
    saveReviewNotes
  })

  const { runGitMutation } = useMobileDiffReviewGitActions({
    client,
    connState,
    worktreeId,
    setActionError,
    setBusyAction,
    loadReviewData
  })

  const {
    clearSentNotes,
    copyNotes,
    createTerminalAndSend,
    loadTerminals,
    openSendSheet,
    sendNoteNow,
    sendPromptToTerminal
  } = useMobileDiffReviewSendActions({
    client,
    connState,
    hostCapabilities,
    worktreeId,
    screenState,
    setActionError,
    sheets,
    saveReviewNotes
  })

  return {
    clearSavedNote,
    clearSentNotes,
    closeComposer,
    copyNotes,
    createTerminalAndSend,
    deleteComment,
    markReviewed,
    selectItem: (item: MobileDiffReviewQueueItem) => {
      navigationRef.current += 1
      selectKey(item.key)
    },
    moveFile: (direction: 'next' | 'previous') => {
      navigationRef.current += 1
      moveSelection(direction)
    },
    openComposer,
    openEditComposer,
    openNewNoteSheet,
    openInSession: async () => {
      // Only working-tree files have a desktop diff tab.
      if (
        !client ||
        !currentItem ||
        (currentItem.scope !== 'unstaged' && currentItem.scope !== 'staged')
      ) {
        return
      }
      const target = {
        worktreeId,
        relativePath: currentItem.filePath,
        staged: currentItem.scope === 'staged'
      }
      setBusyAction('open-in-session')
      try {
        const response = await sourceFileDiffOpenRun.request(client, {
          worktree: `id:${worktreeId}`,
          relativePath: target.relativePath,
          staged: target.staged,
          // A windowless desktop has no held git status to find a staged rename's source.
          ...(target.staged && currentItem.oldPath ? { oldPath: currentItem.oldPath } : {})
        })
        // Why: a host with no renderer (orca serve, orcad) has no tab to open; this screen is the diff view.
        // Not latched: a serve host can gain a window, or the client be replaced, while this screen is open.
        if (isRendererUnavailableReply(response)) {
          setActionError(
            translate(
              'session.useDiffReviewInteractions.sessionTabsUnavailable',
              SESSION_TABS_UNAVAILABLE_MESSAGE
            )
          )
          return
        }
        try {
          sourceFileDiffOpenRun.interpret(response)
        } catch (error) {
          setActionError(
            refusedRpcMessageOrFallback(
              error,
              translate('session.useDiffReviewInteractions.openFailed', 'Unable to open in session')
            )
          )
          return
        }
        const isCurrent = () => mountedRef.current
        // Best effort: the session still opens, on this phone's previous tab, if selecting the diff fails.
        await selectOpenedSessionFileTab(
          client,
          {
            worktreeId: target.worktreeId,
            relativePath: target.relativePath,
            diffSource: target.staged ? 'staged' : 'unstaged'
          },
          isCurrent
        ).catch(() => {})
        if (isCurrent()) {
          onOpenSession()
        }
      } finally {
        setBusyAction(null)
      }
    },
    openSendSheet,
    retryAction: connectionRetryAction({
      hostId,
      needsReconnect: connState !== 'connected',
      forceReconnect: onReconnect,
      reload: () => void loadReviewData()
    }),
    runGitMutation,
    saveComposer,
    sendPromptToTerminal,
    loadTerminals,
    // The sheet's own lines and the terminals it already listed; the draft clears once the note is saved.
    sendRange: async (
      sheet: Extract<ReviewSheet, { kind: 'range' }>,
      terminals?: readonly MobileReviewTerminalTab[]
    ): Promise<{ ok: true } | { ok: false; error: string | null }> => {
      const saved = await saveRangeNote(sheet)
      if (!('comment' in saved)) {
        return { ok: false, error: saved.error }
      }
      clearSavedNote(saved.comment.body)
      sheets.closeSheet('range', sheet)
      await sendNoteNow(saved.comment, terminals)
      return { ok: true }
    },
    // Staging drops the file from the uncommitted queue; land on the file after it, wrapping from the last.
    stageAndOpenNext: async () => {
      if (!currentItem?.canStage) {
        return
      }
      const nextItem =
        filteredQueue.length > 1 ? filteredQueue[(currentIndex + 1) % filteredQueue.length] : null
      const navigation = navigationRef.current
      const staged = await runGitMutation('git.stage', currentItem)
      if (staged && nextItem && navigation === navigationRef.current) {
        selectKey(nextItem.key)
      }
    },
    toggleItemViewed
  }
}
