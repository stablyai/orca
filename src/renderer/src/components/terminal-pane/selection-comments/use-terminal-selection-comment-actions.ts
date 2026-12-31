import { useCallback, useState } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { hasVisibleOverlay, isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store/index'
import { copyTerminalSelection } from '../clipboard/terminal-selection-copy'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import {
  isAgentWaitingOnPromptOrPermission,
  type PendingCommentSubmitGuardSnapshot
} from './terminal-selection-comment-policy'
import { terminalSelectionCommentStore } from './terminal-selection-comment-store'
import { submitTerminalSelectionComments } from './terminal-selection-comment-submit'
import type { SelectionCommentRuntimeFlags } from './use-terminal-selection-comment-listeners'

async function runWithSubmissionLock(
  lockRef: React.RefObject<boolean>,
  setSubmitting: React.Dispatch<React.SetStateAction<boolean>>,
  work: () => Promise<void>
): Promise<void> {
  lockRef.current = true
  setSubmitting(true)
  try {
    await work()
  } finally {
    lockRef.current = false
    setSubmitting(false)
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
  typedPromptDraftRef,
  submissionInFlightRef,
  refreshViewport
}: {
  pane: ManagedPane
  paneKey: string
  tabId: string
  worktreeId: string
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  latestRef: React.RefObject<SelectionCommentRuntimeFlags>
  typedPromptDraftRef: React.RefObject<string>
  submissionInFlightRef: React.RefObject<boolean>
  refreshViewport: () => void
}) {
  const [submitting, setSubmitting] = useState(false)

  const readGuardSnapshot = useCallback((): PendingCommentSubmitGuardSnapshot => {
    const currentStatus = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    const mounted =
      managerRef.current
        ?.getPanes()
        .some((candidate) => candidate.id === pane.id && candidate.leafId === pane.leafId) === true
    const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId() ?? null
    return {
      paneKey,
      ptyId,
      providerSessionId: currentStatus?.providerSession?.id ?? null,
      paneMounted: mounted,
      agentWaitingOnPromptOrPermission: isAgentWaitingOnPromptOrPermission(currentStatus),
      hasExternalModalOrOverlay:
        hasVisibleOverlay({ ignoreContaining: pane.container }) || isModalBackdropShown()
    }
  }, [managerRef, pane.container, pane.id, pane.leafId, paneKey, paneTransportsRef])

  const runSubmitComments = useCallback(async () => {
    if (submissionInFlightRef.current) {
      return
    }
    const pending = terminalSelectionCommentStore.getComments(paneKey)
    if (pending.length === 0) {
      return
    }
    await runWithSubmissionLock(submissionInFlightRef, setSubmitting, async () => {
      await submitTerminalSelectionComments({
        comments: pending,
        hasTypedTerminalPromptText: typedPromptDraftRef.current.trim().length > 0,
        pane,
        tabId,
        worktreeId,
        getManager: () => managerRef.current,
        getPaneTransports: () => paneTransportsRef.current,
        readGuardSnapshot,
        onSubmitted: () => {
          terminalSelectionCommentStore.clearComments(paneKey)
          typedPromptDraftRef.current = ''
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
    submissionInFlightRef,
    tabId,
    typedPromptDraftRef,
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
    terminalSelectionCommentStore.commitDraft(paneKey)
    pane.terminal.clearSelection()
    pane.terminal.focus()
  }, [pane.terminal, paneKey])

  const onCloseDraft = useCallback(
    (restoreTerminalFocus: boolean) => {
      terminalSelectionCommentStore.closeDraft(paneKey)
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
    } else if (activeDraft?.mode === 'create') {
      terminalSelectionCommentStore.discardCreateDraft(paneKey)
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
        terminalSelectionCommentStore.closeDraft(paneKey)
        pane.terminal.focus()
      }
    },
    [pane.terminal, paneKey]
  )

  const onEditComment = useCallback(
    (commentId: string) => {
      const opened = terminalSelectionCommentStore.openEditDraft(paneKey, commentId)
      if (opened) {
        refreshViewport()
      }
    },
    [paneKey, refreshViewport]
  )

  const onDeleteComment = useCallback(
    (commentId: string) => {
      terminalSelectionCommentStore.deleteComment(paneKey, commentId)
    },
    [paneKey]
  )

  const onSendComments = useCallback(() => {
    if (terminalSelectionCommentStore.getDraft(paneKey) !== null) {
      terminalSelectionCommentStore.commitDraft(paneKey)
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
