import { useCallback, useEffect, useRef, useState } from 'react'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { isPageNavigation } from '@/store/slices/ui/page-navigation-closes-agent-drawer'
import { setWorkspaceBoardOpenState } from './workspace-board-open-state'
import { isXtermHelperTextarea } from '../../../terminal-pane/input/focus/regular-terminal-focus-ownership'

const WORKSPACE_BOARD_SHEET_SELECTOR = '[data-workspace-board-sheet]'

// Document capture precedes React; let board text fields own Escape before dismissing the panel.
function isWorkspaceBoardEditableTarget(target: EventTarget | null): boolean {
  return (
    isEditableTarget(target) &&
    target instanceof HTMLElement &&
    target.closest(WORKSPACE_BOARD_SHEET_SELECTOR) !== null
  )
}

const WORKSPACE_BOARD_ESCAPE_BLOCKING_OVERLAY_SELECTOR = [
  '[data-slot="dropdown-menu-content"][data-state="open"]',
  '[data-slot="context-menu-content"][data-state="open"]',
  '[data-slot="popover-content"][data-state="open"]',
  '[role="dialog"][data-state="open"]:not([data-workspace-board-sheet])',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[role="listbox"][data-state="open"]'
].join(', ')

export const TOGGLE_WORKSPACE_BOARD_EVENT = 'orca:toggle-workspace-board'
export const CLOSE_WORKSPACE_BOARD_EVENT = 'orca:close-workspace-board'

export type WorkspaceBoardPanelState = {
  workspaceBoardOpen: boolean
  workspaceBoardRenderedOpen: boolean
  workspaceBoardDragPreviewOpen: boolean
  workspaceBoardMenuOpen: boolean
  openWorkspaceBoard: () => void
  closeWorkspaceBoard: () => void
  toggleWorkspaceBoard: () => void
  handleWorkspaceBoardOpenChange: (open: boolean) => void
  setWorkspaceBoardMenuOpen: (open: boolean) => void
  previewWorkspaceBoardFromDrag: () => void
  solidifyWorkspaceBoardFromDrag: () => void
  cancelWorkspaceBoardDragPreview: () => void
}

export function useWorkspaceBoardPanel(): WorkspaceBoardPanelState {
  const [workspaceBoardOpen, setWorkspaceBoardOpen] = useState(false)
  const [workspaceBoardDragPreviewOpen, setWorkspaceBoardDragPreviewOpen] = useState(false)
  const [workspaceBoardMenuOpen, setWorkspaceBoardMenuOpen] = useState(false)
  const workspaceBoardOpenRef = useRef(workspaceBoardOpen)
  const workspaceBoardDragPreviewOpenRef = useRef(workspaceBoardDragPreviewOpen)
  workspaceBoardOpenRef.current = workspaceBoardOpen
  workspaceBoardDragPreviewOpenRef.current = workspaceBoardDragPreviewOpen

  const openWorkspaceBoard = useCallback(() => {
    if (workspaceBoardOpenRef.current) {
      if (workspaceBoardDragPreviewOpenRef.current) {
        workspaceBoardDragPreviewOpenRef.current = false
        setWorkspaceBoardDragPreviewOpen(false)
      }
      return
    }
    workspaceBoardOpenRef.current = true
    workspaceBoardDragPreviewOpenRef.current = false
    // Record the opening action here rather than in a post-render drawer effect.
    useAppStore.getState().recordFeatureInteraction('workspace-board')
    setWorkspaceBoardOpen(true)
    setWorkspaceBoardDragPreviewOpen(false)
  }, [])

  const closeWorkspaceBoard = useCallback(() => {
    workspaceBoardOpenRef.current = false
    workspaceBoardDragPreviewOpenRef.current = false
    setWorkspaceBoardOpen(false)
    setWorkspaceBoardDragPreviewOpen(false)
    setWorkspaceBoardMenuOpen(false)
  }, [])

  const handleWorkspaceBoardOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        openWorkspaceBoard()
        return
      }
      closeWorkspaceBoard()
    },
    [closeWorkspaceBoard, openWorkspaceBoard]
  )

  const toggleWorkspaceBoard = useCallback(() => {
    if (workspaceBoardOpenRef.current) {
      closeWorkspaceBoard()
      return
    }
    openWorkspaceBoard()
  }, [closeWorkspaceBoard, openWorkspaceBoard])

  const previewWorkspaceBoardFromDrag = useCallback(() => {
    if (workspaceBoardOpenRef.current || workspaceBoardDragPreviewOpenRef.current) {
      return
    }
    workspaceBoardDragPreviewOpenRef.current = true
    setWorkspaceBoardDragPreviewOpen(true)
  }, [])

  const solidifyWorkspaceBoardFromDrag = useCallback(() => {
    if (workspaceBoardOpenRef.current) {
      if (workspaceBoardDragPreviewOpenRef.current) {
        workspaceBoardDragPreviewOpenRef.current = false
        setWorkspaceBoardDragPreviewOpen(false)
      }
      return
    }
    workspaceBoardOpenRef.current = true
    workspaceBoardDragPreviewOpenRef.current = false
    useAppStore.getState().recordFeatureInteraction('workspace-board')
    setWorkspaceBoardOpen(true)
    setWorkspaceBoardDragPreviewOpen(false)
  }, [])

  const cancelWorkspaceBoardDragPreview = useCallback(() => {
    if (!workspaceBoardDragPreviewOpenRef.current) {
      return
    }
    workspaceBoardDragPreviewOpenRef.current = false
    setWorkspaceBoardDragPreviewOpen(false)
  }, [])

  useEffect(() => {
    if (!workspaceBoardOpen) {
      return
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      // A held Escape that just closed a nested overlay must not also close the board.
      if (event.key !== 'Escape' || event.repeat || isImeOwnedKeyboardEvent(event)) {
        return
      }
      if (workspaceBoardMenuOpen) {
        return
      }
      if (isWorkspaceBoardEditableTarget(event.target)) {
        return
      }
      // Dismiss interactive nested overlays first; tooltips must not trap Escape.
      if (document.querySelector(WORKSPACE_BOARD_ESCAPE_BLOCKING_OVERLAY_SELECTOR)) {
        return
      }
      event.preventDefault()
      // xterm ignores defaultPrevented; stop only its Escape so other targets keep theirs (rename/drag cancel).
      if (isXtermHelperTextarea(event.target)) {
        event.stopPropagation()
      }
      closeWorkspaceBoard()
    }

    // The board is non-modal, so Escape can dismiss it while focus is outside the sheet.
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [closeWorkspaceBoard, workspaceBoardMenuOpen, workspaceBoardOpen])

  // Imperative observer: closing on navigation must not re-render the Sidebar on every view change.
  useEffect(() => {
    let previous = useAppStore.getState().activeView
    return subscribeAppStoreKeys(['activeView'], () => {
      const next = useAppStore.getState().activeView
      if (
        isPageNavigation(previous, next) &&
        (workspaceBoardOpenRef.current || workspaceBoardDragPreviewOpenRef.current)
      ) {
        closeWorkspaceBoard()
      }
      previous = next
    })
  }, [closeWorkspaceBoard])

  // Publish open state so the app rail's board button (outside this hook's tree) can show pressed.
  useEffect(() => {
    setWorkspaceBoardOpenState(workspaceBoardOpen)
    return () => setWorkspaceBoardOpenState(false)
  }, [workspaceBoardOpen])

  useEffect(() => {
    window.addEventListener(TOGGLE_WORKSPACE_BOARD_EVENT, toggleWorkspaceBoard)
    window.addEventListener(CLOSE_WORKSPACE_BOARD_EVENT, closeWorkspaceBoard)
    return () => {
      window.removeEventListener(TOGGLE_WORKSPACE_BOARD_EVENT, toggleWorkspaceBoard)
      window.removeEventListener(CLOSE_WORKSPACE_BOARD_EVENT, closeWorkspaceBoard)
    }
  }, [closeWorkspaceBoard, toggleWorkspaceBoard])

  return {
    workspaceBoardOpen,
    workspaceBoardRenderedOpen: workspaceBoardOpen || workspaceBoardDragPreviewOpen,
    workspaceBoardDragPreviewOpen: workspaceBoardDragPreviewOpen && !workspaceBoardOpen,
    workspaceBoardMenuOpen,
    openWorkspaceBoard,
    closeWorkspaceBoard,
    toggleWorkspaceBoard,
    handleWorkspaceBoardOpenChange,
    setWorkspaceBoardMenuOpen,
    previewWorkspaceBoardFromDrag,
    solidifyWorkspaceBoardFromDrag,
    cancelWorkspaceBoardDragPreview
  }
}
