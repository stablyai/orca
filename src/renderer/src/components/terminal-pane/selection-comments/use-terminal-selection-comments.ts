import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { KeybindingOverrides, TerminalShortcutPolicy } from '#shared/keybindings/types'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAgentStatus } from '@/runtime/agent-status/use-agent-status'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { closeSelectionCommentDraftWithAnchor } from './terminal-selection-comment-draft-sync'
import {
  computeComposerPosition,
  computeVisibleCommentMarkers,
  TERMINAL_SELECTION_COMPOSER_MAX_SIZE,
  type ComposerPosition,
  type VisibleCommentMarker
} from './terminal-selection-comment-geometry'
import type {
  TerminalSelectionComment,
  TerminalSelectionCommentDraft,
  TerminalSelectionRange
} from './terminal-selection-comment-model'
import {
  isAgentWaitingOnPromptOrPermission,
  isSelectionCommentEligibleTerminal
} from './terminal-selection-comment-policy'
import { terminalSelectionCommentRuntime } from './terminal-selection-comment-runtime'
import { terminalSelectionCommentStore } from './terminal-selection-comment-store'
import { useTerminalSelectionCommentActions } from './use-terminal-selection-comment-actions'
import {
  useTerminalSelectionCommentListeners,
  type SelectionCommentRuntimeFlags
} from './use-terminal-selection-comment-listeners'
import {
  useTerminalSelectionCommentViewport,
  type TerminalSelectionViewportSnapshot
} from './use-terminal-selection-comment-viewport'

type UseTerminalSelectionCommentsArgs = {
  pane: ManagedPane
  tabId: string
  worktreeId: string
  isActive: boolean
  isVisible: boolean
  isChatViewCovered: boolean
  searchOpen: boolean
  contextMenuOpen: boolean
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  keybindings: KeybindingOverrides | undefined
  terminalShortcutPolicy: TerminalShortcutPolicy
}

type TerminalSelectionCommentsViewModel = {
  eligible: boolean
  comments: readonly TerminalSelectionComment[]
  draft: TerminalSelectionCommentDraft | null
  composerPosition: ComposerPosition | null
  visibleMarkers: readonly VisibleCommentMarker[]
  submitting: boolean
  waitingOnPromptOrPermission: boolean
  keybindings: KeybindingOverrides | undefined
  terminalShortcutPolicy: TerminalShortcutPolicy
  hasTerminalSelection: () => boolean
  onDraftChange: (text: string) => void
  onCommitDraft: () => void
  onCloseDraft: (restoreTerminalFocus: boolean) => void
  onDeleteActiveDraft: () => void
  onCopyTerminalSelection: (closeEmptyDraft: boolean) => void
  onEditComment: (commentId: string) => void
  onDeleteComment: (commentId: string) => void
  onSendComments: () => void
}

function resolveAnchorRangeForDraft(
  draft: TerminalSelectionCommentDraft,
  viewport: TerminalSelectionViewportSnapshot
): TerminalSelectionRange {
  if (draft.mode === 'create') {
    if (viewport.draftAnchor?.status === 'anchored') {
      const delta = viewport.draftAnchor.line - draft.startLine
      return {
        start: {
          x: draft.selectionRange.start.x,
          y: Math.max(0, draft.selectionRange.start.y + delta)
        },
        end: { x: draft.selectionRange.end.x, y: Math.max(0, draft.selectionRange.end.y + delta) }
      }
    }
    if (viewport.draftAnchor?.status === 'expired') {
      return {
        start: { x: draft.selectionRange.start.x, y: viewport.viewportY },
        end: { x: draft.selectionRange.end.x, y: viewport.viewportY }
      }
    }
    return draft.selectionRange
  }

  const editAnchor = viewport.commentAnchors.get(draft.commentId)
  const resolvedLine =
    editAnchor?.status === 'anchored'
      ? editAnchor.line
      : editAnchor?.status === 'expired'
        ? viewport.viewportY
        : draft.startLine
  return {
    start: { x: 0, y: resolvedLine },
    end: { x: Math.max(0, viewport.cols - 4), y: resolvedLine }
  }
}

function resolveComposerPositionForDraft(
  eligible: boolean,
  draft: TerminalSelectionCommentDraft | null,
  viewport: TerminalSelectionViewportSnapshot | null
): ComposerPosition | null {
  if (!eligible || !draft || !viewport) {
    return null
  }
  return computeComposerPosition({
    selectionRange: resolveAnchorRangeForDraft(draft, viewport),
    viewportY: viewport.viewportY,
    cols: viewport.cols,
    rows: viewport.rows,
    screenRect: viewport.screenRect,
    containerSize: viewport.containerSize,
    popoverSize: TERMINAL_SELECTION_COMPOSER_MAX_SIZE,
    topInset: viewport.topInset
  })
}

export function useTerminalSelectionComments({
  pane,
  tabId,
  worktreeId,
  isActive,
  isVisible,
  isChatViewCovered,
  searchOpen,
  contextMenuOpen,
  managerRef,
  paneTransportsRef,
  keybindings,
  terminalShortcutPolicy
}: UseTerminalSelectionCommentsArgs): TerminalSelectionCommentsViewModel {
  const paneKey = makePaneKey(tabId, pane.leafId)
  const foregroundAgent = useAppStoreEntry('paneForegroundAgentByPaneKey', paneKey)
  const launchConfigAgentType = useAppStoreEntry('agentLaunchConfigByPaneKey', paneKey)?.identity
    .agentType
  const runtimeTabTitles = useAppStoreEntry('runtimePaneTitlesByTabId', tabId)
  const terminalTitle = runtimeTabTitles?.[pane.id] ?? null
  const agentStatus = useAgentStatus(paneKey)

  const eligible = isSelectionCommentEligibleTerminal({
    settingEnabled: true,
    isChatViewCovered,
    foregroundAgent,
    agentStatus,
    launchConfigAgentType,
    terminalTitle
  })
  const waitingOnPromptOrPermission = isAgentWaitingOnPromptOrPermission(agentStatus)
  const providerSessionId = agentStatus?.providerSession?.id ?? null

  const subscribeStore = useCallback(
    (listener: () => void) => terminalSelectionCommentStore.subscribe(paneKey, listener),
    [paneKey]
  )
  const getStoreSnapshot = useCallback(
    () => terminalSelectionCommentStore.getSnapshot(paneKey),
    [paneKey]
  )
  const snapshot = useSyncExternalStore(subscribeStore, getStoreSnapshot)

  const latestRef = useRef<SelectionCommentRuntimeFlags>({
    eligible,
    isActive,
    isVisible,
    isChatViewCovered,
    searchOpen,
    contextMenuOpen,
    waitingOnPromptOrPermission
  })

  useLayoutEffect(() => {
    latestRef.current = {
      eligible,
      isActive,
      isVisible,
      isChatViewCovered,
      searchOpen,
      contextMenuOpen,
      waitingOnPromptOrPermission
    }
  })

  const { viewportSnapshot, refreshViewport } = useTerminalSelectionCommentViewport({
    pane,
    paneKey,
    eligible,
    comments: snapshot.comments,
    hasDraft: snapshot.draft !== null
  })

  const actions = useTerminalSelectionCommentActions({
    pane,
    paneKey,
    tabId,
    worktreeId,
    managerRef,
    paneTransportsRef,
    latestRef,
    refreshViewport
  })

  useTerminalSelectionCommentListeners({
    pane,
    paneKey,
    eligible,
    latestRef,
    refreshViewport,
    onTriggerSubmit: actions.triggerSubmit
  })

  // Preserve open draft without touching terminal input when focus/session shifts or a permission prompt activates.
  useEffect(() => {
    if (!eligible || !isActive || !isVisible || waitingOnPromptOrPermission) {
      closeSelectionCommentDraftWithAnchor(paneKey)
    }
  }, [eligible, isActive, isVisible, paneKey, waitingOnPromptOrPermission])

  // Preserve any open draft if this portal unmounts (for example when switching away from the tab).
  useEffect(() => {
    return () => {
      closeSelectionCommentDraftWithAnchor(paneKey)
    }
  }, [paneKey])

  // Close open composer cleanly (preserving text) if the underlying agent session switches.
  const previousSessionIdRef = useRef(providerSessionId)
  useEffect(() => {
    if (
      previousSessionIdRef.current !== null &&
      providerSessionId !== null &&
      previousSessionIdRef.current !== providerSessionId
    ) {
      closeSelectionCommentDraftWithAnchor(paneKey)
      terminalSelectionCommentRuntime.resetPromptPresence(paneKey)
      terminalSelectionCommentRuntime.clearPastedBatch(paneKey)
    }
    previousSessionIdRef.current = providerSessionId
  }, [paneKey, providerSessionId])

  const visibleMarkers: VisibleCommentMarker[] =
    eligible && viewportSnapshot
      ? computeVisibleCommentMarkers({
          comments: snapshot.comments,
          viewportY: viewportSnapshot.viewportY,
          rows: viewportSnapshot.rows,
          screenRect: viewportSnapshot.screenRect,
          resolvedAnchors: viewportSnapshot.commentAnchors
        })
      : []

  const composerPosition = resolveComposerPositionForDraft(
    eligible,
    snapshot.draft,
    viewportSnapshot
  )

  return {
    eligible,
    comments: snapshot.comments,
    draft: snapshot.draft,
    composerPosition,
    visibleMarkers,
    submitting: actions.submitting,
    waitingOnPromptOrPermission,
    keybindings,
    terminalShortcutPolicy,
    hasTerminalSelection: actions.hasTerminalSelection,
    onDraftChange: actions.onDraftChange,
    onCommitDraft: actions.onCommitDraft,
    onCloseDraft: actions.onCloseDraft,
    onDeleteActiveDraft: actions.onDeleteActiveDraft,
    onCopyTerminalSelection: actions.onCopyTerminalSelection,
    onEditComment: actions.onEditComment,
    onDeleteComment: actions.onDeleteComment,
    onSendComments: actions.onSendComments
  }
}
