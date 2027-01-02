import { useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import {
  isEventTargetInsideFloatingWorkspacePanel,
  isFloatingWorkspaceTerminalInputTarget
} from '@/store/workspaces/floating/floating-workspace-terminal-actions'

let lastReportedFloatingFocus: { panelFocused: boolean; terminalFocused: boolean } | null = null
let lastReportedFloatingFocusFn: unknown = null

const panelListeners = new Set<() => void>()
function notifyPanelFocus(): void {
  for (const listener of panelListeners) {
    listener()
  }
}

function subscribePanelFocus(listener: () => void): () => void {
  if (panelListeners.size === 0) {
    // Guest transitions can blur the renderer without a corresponding panel focus event.
    window.addEventListener('blur', notifyPanelFocus, true)
    window.addEventListener('focus', notifyPanelFocus, true)
  }
  panelListeners.add(listener)
  return () => {
    panelListeners.delete(listener)
    if (panelListeners.size === 0) {
      window.removeEventListener('blur', notifyPanelFocus, true)
      window.removeEventListener('focus', notifyPanelFocus, true)
    }
  }
}

function readPanelFocus(): boolean {
  const active = document.activeElement
  if (active?.tagName !== 'WEBVIEW') {
    return lastReportedFloatingFocus?.panelFocused === true
  }
  // Client-hosted guests live under document.body. Match their stable page ID to the
  // pane while leaving main's shortcut and terminal ownership released on window blur.
  const pageId = active
    .closest('[data-browser-client-page-id]')
    ?.getAttribute('data-browser-client-page-id')
  if (!pageId) {
    return isEventTargetInsideFloatingWorkspacePanel(active)
  }
  return (
    document.querySelector(
      `[data-floating-terminal-panel] [data-browser-page-pane-id="${CSS.escape(pageId)}"]`
    ) !== null
  )
}

const unfocused = (): boolean => false

export function useFloatingPanelFocused(enabled: boolean): boolean {
  return useSyncExternalStore(
    enabled ? subscribePanelFocus : subscribeToNothing,
    enabled ? readPanelFocus : unfocused,
    unfocused
  )
}

export function reportFloatingFocus(next: EventTarget | null, release = false): void {
  const setFloatingFocus = window.api.ui.setFloatingFocus
  const wasFocused = lastReportedFloatingFocus?.panelFocused === true
  if (setFloatingFocus !== lastReportedFloatingFocusFn) {
    lastReportedFloatingFocus = null
    lastReportedFloatingFocusFn = setFloatingFocus
  }
  const terminalFocused = !release && isFloatingWorkspaceTerminalInputTarget(next)
  const panelFocused =
    !release && (terminalFocused || isEventTargetInsideFloatingWorkspacePanel(next))
  if (
    lastReportedFloatingFocus !== null &&
    lastReportedFloatingFocus.panelFocused === panelFocused &&
    lastReportedFloatingFocus.terminalFocused === terminalFocused
  ) {
    return
  }
  lastReportedFloatingFocus = { panelFocused, terminalFocused }
  if (wasFocused !== panelFocused) {
    notifyPanelFocus()
  }
  // Dev reloads can pair a new renderer with an older preload.
  if (typeof setFloatingFocus === 'function') {
    setFloatingFocus({ panelFocused, terminalFocused })
  }
}
