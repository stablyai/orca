import { useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import {
  isEventTargetInsideFloatingWorkspacePanel,
  isFloatingWorkspaceTerminalInputTarget
} from '@/store/workspaces/floating/floating-workspace-terminal-actions'

let lastReportedFloatingFocus: { panelFocused: boolean; terminalFocused: boolean } | null = null
let lastReportedFloatingFocusFn: unknown = null

const panelListeners = new Set<() => void>()
function subscribePanelFocus(listener: () => void): () => void {
  panelListeners.add(listener)
  return () => panelListeners.delete(listener)
}

const readPanelFocus = (): boolean => lastReportedFloatingFocus?.panelFocused === true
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
  const wasFocused = readPanelFocus()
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
    for (const listener of panelListeners) {
      listener()
    }
  }
  // Dev reloads can pair a new renderer with an older preload.
  if (typeof setFloatingFocus === 'function') {
    setFloatingFocus({ panelFocused, terminalFocused })
  }
}
