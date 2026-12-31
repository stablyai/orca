import { useEffect } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { hasVisibleOverlay, isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { readTerminalClipboardSelection } from '../clipboard/terminal-clipboard-selection-text'
import { hasPendingTerminalImeComposition } from '../input/ime/terminal-ime-composition-route'
import { isEditableTarget } from '../input/keyboard/terminal-keyboard-shortcut-matching'
import { normalizeSelectedQuote } from './terminal-selection-comment-model'
import {
  shouldSubmitPendingCommentsOnTerminalEnter,
  updateTypedPromptDraftPresence
} from './terminal-selection-comment-policy'
import { terminalSelectionCommentStore } from './terminal-selection-comment-store'

export type SelectionCommentRuntimeFlags = {
  eligible: boolean
  isActive: boolean
  isVisible: boolean
  searchOpen: boolean
  contextMenuOpen: boolean
  waitingOnPromptOrPermission: boolean
}

export function useTerminalSelectionCommentListeners({
  pane,
  paneKey,
  eligible,
  latestRef,
  typedPromptDraftRef,
  submissionInFlightRef,
  refreshViewport,
  onTriggerSubmit
}: {
  pane: ManagedPane
  paneKey: string
  eligible: boolean
  latestRef: React.RefObject<SelectionCommentRuntimeFlags>
  typedPromptDraftRef: React.RefObject<string>
  submissionInFlightRef: React.RefObject<boolean>
  refreshViewport: () => void
  onTriggerSubmit: () => void
}): void {
  useEffect(() => {
    if (!eligible) {
      return
    }
    let pointerSelecting = false
    let selectionRafId: number | null = null

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || !(event.target instanceof Node)) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('[data-terminal-selection-comments-ui]')
      ) {
        return
      }
      if (pane.terminal.element?.contains(event.target)) {
        pointerSelecting = true
      }
    }

    const onPointerUp = (): void => {
      if (!pointerSelecting) {
        return
      }
      pointerSelecting = false
      if (selectionRafId !== null) {
        window.cancelAnimationFrame(selectionRafId)
      }
      selectionRafId = window.requestAnimationFrame(() => {
        selectionRafId = null
        const current = latestRef.current
        if (
          !current.eligible ||
          !current.isActive ||
          !current.isVisible ||
          current.searchOpen ||
          current.contextMenuOpen ||
          current.waitingOnPromptOrPermission
        ) {
          return
        }
        if (hasVisibleOverlay({ ignoreContaining: pane.container }) || isModalBackdropShown()) {
          return
        }
        if (!pane.terminal.hasSelection()) {
          return
        }
        const quote = normalizeSelectedQuote(readTerminalClipboardSelection(pane.terminal))
        const range = pane.terminal.getSelectionPosition()
        if (!quote || !range) {
          return
        }
        const opened = terminalSelectionCommentStore.openCreateDraft(paneKey, {
          quote,
          startLine: range.start.y,
          endLine: range.end.y,
          selectionRange: range
        })
        if (opened) {
          refreshViewport()
        }
      })
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isEditableTarget(event.target)) {
        return
      }
      if (hasPendingTerminalImeComposition(pane.terminal.element)) {
        return
      }
      const current = latestRef.current
      const storeSnapshot = terminalSelectionCommentStore.getSnapshot(paneKey)
      const hasExternalOverlay =
        hasVisibleOverlay({ ignoreContaining: pane.container }) || isModalBackdropShown()
      if (
        !shouldSubmitPendingCommentsOnTerminalEnter({
          eligible: current.eligible,
          pendingCommentCount: storeSnapshot.comments.length,
          composerOpen: storeSnapshot.draft !== null,
          submissionInFlight: submissionInFlightRef.current,
          hasExternalModalOrOverlay: hasExternalOverlay,
          agentWaitingOnPromptOrPermission: current.waitingOnPromptOrPermission,
          event
        })
      ) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      onTriggerSubmit()
    }

    const dataDisposable = pane.terminal.onData((data) => {
      if (submissionInFlightRef.current) {
        return
      }
      typedPromptDraftRef.current = updateTypedPromptDraftPresence(
        typedPromptDraftRef.current,
        data
      )
    })

    pane.container.addEventListener('pointerdown', onPointerDown, { capture: true })
    window.addEventListener('pointerup', onPointerUp, { capture: true })
    pane.container.addEventListener('keydown', onKeyDown, { capture: true })

    return () => {
      if (selectionRafId !== null) {
        window.cancelAnimationFrame(selectionRafId)
      }
      dataDisposable.dispose()
      pane.container.removeEventListener('pointerdown', onPointerDown, { capture: true })
      window.removeEventListener('pointerup', onPointerUp, { capture: true })
      pane.container.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [
    eligible,
    latestRef,
    onTriggerSubmit,
    pane.container,
    pane.terminal,
    paneKey,
    refreshViewport,
    submissionInFlightRef,
    typedPromptDraftRef
  ])
}
