import { useCallback, useSyncExternalStore } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { isPtyLocked } from '@/lib/pane-manager/mobile-driver-state'
import { hasVisibleOverlay, isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store/index'
import { copyTerminalSelection } from '../clipboard/terminal-selection-copy'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import {
  closeSelectionCommentDraftWithAnchor,
  commitSelectionCommentDraftWithAnchor,
  openEditSelectionCommentDraftWithAnchor
} from './terminal-selection-comment-draft-sync'
import {
  isAgentWaitingOnPromptOrPermission,
  isSelectionCommentEligibleTerminal,
  type PendingCommentSubmitGuardSnapshot
} from './terminal-selection-comment-policy'
import { terminalSelectionCommentRuntime } from './terminal-selection-comment-runtime'
import { terminalSelectionCommentStore } from './terminal-selection-comment-store'
import { submitTerminalSelectionComments } from './terminal-selection-comment-submit'
import type { SelectionCommentRuntimeFlags } from './use-terminal-selection-comment-listeners'

async function runWithPaneSubmissionLock(
  paneKey: string,
  work: () => Promise<void>
): Promise<void> {
  if (!terminalSelectionCommentRuntime.tryAcquireSubmissionLock(paneKey)) {
    return
  }
  try {
    await work()
  } finally {
    terminalSelectionCommentRuntime.releaseSubmissionLock(paneKey)
  }
}

export function useTerminalSelectionCommentActions({
  pane,
  paneKey,
  tabId,
  worktreeId,
  managerRef,
  paneTransportsRef,
  latestRef,
  refreshViewport
}: {
  pane: ManagedPane
  paneKey: string
  tabId: string
  worktreeId: string
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  latestRef: React.RefObject<SelectionCommentRuntimeFlags>
  refreshViewport: () => void
}) {
  const subscribeSubmitting = useCallback(
    (listener: () => void) =>
      terminalSelectionCommentRuntime.subscribeSubmissionState(paneKey, listener),
    [paneKey]
  )
  const getSubmittingSnapshot = useCallback(
    () => terminalSelectionCommentRuntime.isSubmissionInFlight(paneKey),
    [paneKey]
  )
  const submitting = useSyncExternalStore(subscribeSubmitting, getSubmittingSnapshot)

  const readGuardSnapshot = useCallback((): PendingCommentSubmitGuardSnapshot => {
    const storeState = useAppStore.getState()
    const currentStatus = storeState.agentStatusByPaneKey.get(paneKey)
    const mounted =
      managerRef.current
        ?.getPanes()
        .some((candidate) => candidate.id === pane.id && candidate.leafId === pane.leafId) === true
    const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId() ?? null
    const isAgentForeground = isSelectionCommentEligibleTerminal({
      settingEnabled: storeState.settings?.terminalSelectionCommentsEnabled === true,
      isChatViewCovered: latestRef.current.isChatViewCovered,
      foregroundAgent: storeState.paneForegroundAgentByPaneKey[paneKey],
      agentStatus: currentStatus,
      launchConfigAgentType: storeState.agentLaunchConfigByPaneKey[paneKey]?.identity.agentType,
      terminalTitle: storeState.runtimePaneTitlesByTabId[tabId]?.[pane.id] ?? null
    })
    return {
      paneKey,
      ptyId,
      providerSessionId: currentStatus?.providerSession?.id ?? null,
      paneMounted: mounted,
      isAgentForeground,
      isPtyLocked: ptyId !== null && isPtyLocked(ptyId),
      agentWaitingOnPromptOrPermission: isAgentWaitingOnPromptOrPermission(currentStatus),
      hasExternalModalOrOverlay:
        hasVisibleOverlay({ ignoreContaining: pane.container }) || isModalBackdropShown()
    }
  }, [
    latestRef,
    managerRef,
    pane.container,
    pane.id,
    pane.leafId,
    paneKey,
    paneTransportsRef,
    tabId
  ])

  const runSubmitComments = useCallback(async () => {
    const pending = terminalSelectionCommentStore.getComments(paneKey)
    if (pending.length === 0) {
      return
    }
    await runWithPaneSubmissionLock(paneKey, async () => {
      const currentPending = terminalSelectionCommentStore.getComments(paneKey)
      if (currentPending.length === 0) {
        return
      }
      await submitTerminalSelectionComments({
        comments: currentPending,
        hasTypedTerminalPromptText: terminalSelectionCommentRuntime.hasTypedPromptText(paneKey),
        pane,
        tabId,
        worktreeId,
        getManager: () => managerRef.current,
        getPaneTransports: () => paneTransportsRef.current,
        readGuardSnapshot,
        onSubmitted: (submittedVersions) => {
          const removed = terminalSelectionCommentStore.removeSubmittedComments(
            paneKey,
            submittedVersions
          )
          terminalSelectionCommentRuntime.disposeCommentAnchors(
            paneKey,
            removed.map((item) => item.id)
          )
          terminalSelectionCommentRuntime.resetPromptPresence(paneKey)
        },
        shouldFocusAfterSubmit: () => latestRef.current.isActive && latestRef.current.isVisible
      })
    })
  }, [
    latestRef,
    managerRef,
    pane,
    paneKey,
    paneTransportsRef,
    readGuardSnapshot,
    tabId,
    worktreeId
  ])

  const triggerSubmit = useCallback(() => {
    void runSubmitComments()
  }, [runSubmitComments])

  const hasTerminalSelection = useCallback(() => pane.terminal.hasSelection(), [pane.terminal])

  const onDraftChange = useCallback(
    (text: string) => {
      terminalSelectionCommentStore.updateDraftText(paneKey, text)
    },
    [paneKey]
  )

  const onCommitDraft = useCallback(() => {
    commitSelectionCommentDraftWithAnchor(paneKey)
    pane.terminal.clearSelection()
    pane.terminal.focus()
  }, [pane.terminal, paneKey])

  const onCloseDraft = useCallback(
    (restoreTerminalFocus: boolean) => {
      closeSelectionCommentDraftWithAnchor(paneKey)
      if (restoreTerminalFocus) {
        pane.terminal.focus()
      }
    },
    [pane.terminal, paneKey]
  )

  const onDeleteActiveDraft = useCallback(() => {
    const activeDraft = terminalSelectionCommentStore.getDraft(paneKey)
    if (activeDraft?.mode === 'edit') {
      terminalSelectionCommentStore.deleteComment(paneKey, activeDraft.commentId)
      terminalSelectionCommentRuntime.disposeCommentAnchor(paneKey, activeDraft.commentId)
      terminalSelectionCommentRuntime.clearPastedBatch(paneKey)
    } else if (activeDraft?.mode === 'create') {
      terminalSelectionCommentStore.discardCreateDraft(paneKey)
      terminalSelectionCommentRuntime.disposeDraftAnchor(paneKey)
    }
    pane.terminal.focus()
  }, [pane.terminal, paneKey])

  const onCopyTerminalSelection = useCallback(
    (closeEmptyDraft: boolean) => {
      void copyTerminalSelection({
        terminal: pane.terminal,
        writeClipboardText: window.api.ui.writeTerminalClipboardText
      }).catch(() => {})
      if (closeEmptyDraft) {
        closeSelectionCommentDraftWithAnchor(paneKey)
        pane.terminal.focus()
      }
    },
    [pane.terminal, paneKey]
  )

  const onEditComment = useCallback(
    (commentId: string) => {
      if (openEditSelectionCommentDraftWithAnchor(paneKey, commentId)) {
        refreshViewport()
      }
    },
    [paneKey, refreshViewport]
  )

  const onDeleteComment = useCallback(
    (commentId: string) => {
      if (terminalSelectionCommentStore.deleteComment(paneKey, commentId)) {
        terminalSelectionCommentRuntime.disposeCommentAnchor(paneKey, commentId)
        terminalSelectionCommentRuntime.clearPastedBatch(paneKey)
      }
    },
    [paneKey]
  )

  const onSendComments = useCallback(() => {
    if (terminalSelectionCommentStore.getDraft(paneKey) !== null) {
      commitSelectionCommentDraftWithAnchor(paneKey)
    }
    void runSubmitComments()
  }, [paneKey, runSubmitComments])

  return {
    submitting,
    triggerSubmit,
    hasTerminalSelection,
    onDraftChange,
    onCommitDraft,
    onCloseDraft,
    onDeleteActiveDraft,
    onCopyTerminalSelection,
    onEditComment,
    onDeleteComment,
    onSendComments
  }
}
