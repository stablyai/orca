import { useCallback, useRef, useState } from 'react'
import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import type { TerminalFrame } from '../../webview/terminal-webview-messages'
import {
  resolveTerminalPaneHandles,
  terminalPaneViewport,
  type TerminalPaneViewport
} from './mobile-terminal-pane-layout'

/** The terminals side by side on screen, and the room each was measured to have. */
export function useTerminalPanes({
  tabState,
  terminalState
}: Pick<MobileSessionGroups, 'tabState' | 'terminalState'>) {
  // Carry measured phone dimensions on subscribes so the host fits before snapshot serialization.
  const viewportRef = useRef<{ cols: number; rows: number } | null>(null)
  const viewportMeasuredRef = useRef(false)
  const terminalPaneViewportsRef = useRef(new Map<string, TerminalPaneViewport>())
  const getTerminalPaneViewport = useCallback(
    (handle: string) => terminalPaneViewport(terminalPaneViewportsRef.current, handle),
    []
  )
  const [splitTerminalHandles, setSplitTerminalHandles] = useState<readonly string[] | null>(null)
  const paneTerminalHandles = resolveTerminalPaneHandles(
    tabState.activeHandle,
    splitTerminalHandles,
    terminalState.terminals.map((terminal) => terminal.handle)
  )
  // The controller publishes the committed list, once native chat has had its say.
  const visibleTerminalHandlesRef = useRef<readonly string[]>(paneTerminalHandles)
  // False while another screen covers the session: no terminal view, recovery paths included, subscribes until it shows.
  const routeShownRef = useRef(true)
  // Fit the unrounded measured frame; window height can exceed visible area.
  const terminalFrameRef = useRef<TerminalFrame | null>(null)
  return {
    viewportRef,
    viewportMeasuredRef,
    terminalPaneViewportsRef,
    getTerminalPaneViewport,
    paneTerminalHandles,
    setSplitTerminalHandles,
    visibleTerminalHandlesRef,
    routeShownRef,
    terminalFrameRef
  }
}
