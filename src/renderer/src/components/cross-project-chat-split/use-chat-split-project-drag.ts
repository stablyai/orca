import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { resolveChatSplitReference } from './chat-split-placement'
import {
  commitChatSplitDrop,
  resolveChatSplitDropTarget,
  type ChatSplitDropTarget
} from './chat-split-drop-target'
import type { ChatSplitReference } from './chat-split-reference'

export function useChatSplitProjectDrag(
  showTarget: (target: ChatSplitDropTarget | null) => void
): void {
  useEffect(() => {
    let drag: {
      row: HTMLElement
      pointerId: number
      x: number
      y: number
      reference: ChatSplitReference
      started: boolean
      userSelect: string
      target: ChatSplitDropTarget | null
    } | null = null
    let suppressClick: HTMLElement | null = null
    const stop = (commit: boolean): void => {
      const current = drag
      drag = null
      showTarget(null)
      if (!current?.started) {
        return
      }
      document.body.style.userSelect = current.userSelect
      suppressClick = current.row
      if (current.row.hasPointerCapture(current.pointerId)) {
        current.row.releasePointerCapture(current.pointerId)
      }
      if (commit && current.target) {
        commitChatSplitDrop(current.target)
      }
    }
    const pointerDown = (event: PointerEvent): void => {
      if (
        drag ||
        !event.isPrimary ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return
      }
      suppressClick = null
      const element = event.target instanceof Element ? event.target : null
      const row = element?.closest<HTMLElement>('[data-workspace-agent-row]')
      if (
        !row ||
        row.dataset.agentSendTarget ||
        element?.closest('button, input, textarea, [contenteditable="true"]')
      ) {
        return
      }
      const worktreeId = row.dataset.workspaceAgentWorktreeId
      const paneKey =
        row.dataset.workspaceAgentActivationPaneKey ?? row.dataset.workspaceAgentPaneKey
      if (!worktreeId || !paneKey) {
        return
      }
      const sessionId = chatPaneKeySessionId(paneKey)
      const terminalId = parsePaneKey(paneKey)?.tabId
      const tab = useAppStore
        .getState()
        .unifiedTabsByWorktree[worktreeId]?.find(
          (candidate) => candidate.entityId === (sessionId ?? terminalId)
        )
      const reference = tab && resolveChatSplitReference(useAppStore.getState(), worktreeId, tab.id)
      if (!reference) {
        return
      }
      drag = {
        row,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        reference,
        started: false,
        userSelect: document.body.style.userSelect,
        target: null
      }
    }
    const pointerMove = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointerId) {
        return
      }
      if (!drag.started) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) {
          return
        }
        drag.started = true
        document.body.style.userSelect = 'none'
        drag.row.setPointerCapture(event.pointerId)
      }
      event.preventDefault()
      const pane = [...document.querySelectorAll<HTMLElement>('[data-chat-split-pane]')].find(
        (pane) => {
          const rect = pane.getBoundingClientRect()
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom
          )
        }
      )
      drag.target = pane
        ? resolveChatSplitDropTarget(
            drag.reference,
            pane.dataset.chatSplitPane!,
            pane.getBoundingClientRect(),
            { x: event.clientX, y: event.clientY }
          )
        : null
      showTarget(drag.target)
    }
    const pointerUp = (event: PointerEvent): void => {
      if (drag?.pointerId === event.pointerId) {
        stop(true)
      }
    }
    const pointerCancel = (event: PointerEvent): void => {
      if (drag?.pointerId === event.pointerId) {
        stop(false)
      }
    }
    const keyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && drag) {
        event.preventDefault()
        stop(false)
      }
    }
    const click = (event: MouseEvent): void => {
      if (suppressClick && event.target instanceof Node && suppressClick.contains(event.target)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      suppressClick = null
    }
    const nativeDrag = (event: DragEvent): void => {
      if (drag) {
        event.preventDefault()
      }
    }
    const blur = (): void => stop(false)
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('pointermove', pointerMove, { capture: true, passive: false })
    document.addEventListener('pointerup', pointerUp, true)
    document.addEventListener('pointercancel', pointerCancel, true)
    document.addEventListener('keydown', keyDown, true)
    document.addEventListener('click', click, true)
    document.addEventListener('dragstart', nativeDrag, true)
    window.addEventListener('blur', blur)
    return () => {
      stop(false)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('pointermove', pointerMove, true)
      document.removeEventListener('pointerup', pointerUp, true)
      document.removeEventListener('pointercancel', pointerCancel, true)
      document.removeEventListener('keydown', keyDown, true)
      document.removeEventListener('click', click, true)
      document.removeEventListener('dragstart', nativeDrag, true)
      window.removeEventListener('blur', blur)
    }
  }, [showTarget])
}
