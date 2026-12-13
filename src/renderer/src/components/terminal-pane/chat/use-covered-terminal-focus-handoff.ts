import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import {
  resumeTerminalCursorBlink,
  suspendTerminalCursorBlink
} from '@/lib/pane-manager/pane-focus/pane-cursor-blink-suspension'
import { isManagedPaneDisplayNone } from '@/lib/pane-manager/terminal-fit/pane-display-visibility'
import { flushDeferredPaneMetricOptionsIfMeasurable } from '@/lib/pane-manager/terminal-fit/pane-fit-measurability'
import { restoreWebglAfterChatCover } from '@/lib/pane-manager/terminal-rendering/pane-rendering-control'
import { presentPaneViewport } from '@/lib/pane-manager/terminal-rendering/pane-viewport-present'
import { isTerminalWebglAttached } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-memory-rebuild'
import { repairPaneWebglCanvasDpr } from '@/lib/pane-manager/terminal-rendering/terminal-canvas-dpr-repair'
import { setWebglChatCoverOccluded } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-hidden-canvas-release'
import { focusNativeChatPromptCard } from '../../native-chat/prompts/use-native-chat-prompt-card-focus'

export type CoveredTerminalPane = Pick<ManagedPane, 'container' | 'terminal'> | ManagedPane

function applyCoveredTerminalLifecycle(
  cover: HTMLElement,
  mountedPane: CoveredTerminalPane,
  getLatestPane: () => CoveredTerminalPane
): () => void {
  const { container, terminal } = mountedPane
  const terminalElement = terminal.element
  const ownerDocument = cover.ownerDocument
  const xtermContainer = container.querySelector<HTMLElement>(':scope > .xterm-container')

  // Focus first: making a focused element inert drops focus to <body>.
  if (terminalElement && terminalElement.contains(ownerDocument.activeElement)) {
    if (!focusNativeChatPromptCard(cover, null)) {
      cover.focus({ preventScroll: true })
    }
  }
  // Blur before inert/display:none so xterm tears down focus state and stops blinking cleanly.
  terminal.blur?.()
  if (terminalElement) {
    terminalElement.inert = true
  }
  // Mark occluded before display:none so the hidden-canvas releaser arms the 5s chat-cover delay instead of the 30s hidden delay.
  setWebglChatCoverOccluded(terminal, true)
  const previousDisplay = xtermContainer?.style.display ?? ''
  if (xtermContainer) {
    xtermContainer.style.display = 'none'
  }
  if (isTerminalWebglAttached(terminal)) {
    suspendTerminalCursorBlink(terminal, 'chat-cover')
  }

  return () => {
    // Unhide first so measurability, WebGL recovery, and focus restoration see a displayed element.
    if (xtermContainer) {
      xtermContainer.style.display = previousDisplay
    }
    setWebglChatCoverOccluded(terminal, false)
    resumeTerminalCursorBlink(terminal, 'chat-cover')
    restoreWebglAfterChatCover(terminal)
    const latestPane = getLatestPane()
    const activePane =
      latestPane.terminal === terminal && latestPane.container === container
        ? latestPane
        : mountedPane
    if ('fitAddon' in activePane && !isManagedPaneDisplayNone(activePane)) {
      flushDeferredPaneMetricOptionsIfMeasurable(activePane)
      const dprState = repairPaneWebglCanvasDpr(activePane)
      if (dprState !== 'released') {
        presentPaneViewport(activePane)
      }
    }
    if (terminalElement) {
      terminalElement.inert = false
    }
    // Unmount cleanup runs before React detaches the cover, so this still sees chat focus.
    if (terminalElement && cover.contains(ownerDocument.activeElement)) {
      terminal.focus()
    }
  }
}

/** Hide, blur, and park a covered terminal during chat mode, then restore rendering and focus in strict order on unmount. */
export function useCoveredTerminalFocusHandoff(
  coverRef: RefObject<HTMLElement | null>,
  pane: CoveredTerminalPane
): void {
  const paneRef = useRef(pane)
  useLayoutEffect(() => {
    paneRef.current = pane
  })
  const { container, terminal } = pane

  useLayoutEffect(() => {
    const cover = coverRef.current
    if (!cover) {
      return
    }
    return applyCoveredTerminalLifecycle(cover, paneRef.current, () => paneRef.current)
  }, [coverRef, container, terminal])
}
