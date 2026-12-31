import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { onPageLeaving } from '../../mobile-web-shell/bridge/page-lifecycle/page-leaving'

// A full screen in many colours runs to a few tens of thousands; past this it costs more than it helps.
const MAX_KEPT_SCREEN_CHARS = 64 * 1024

/** Keeps each terminal's screen on the phone as it is left, and draws it on the next open until the live one lands. */
export function useTerminalLastRows(
  scope: Pick<
    MobileSessionGroups,
    'panes' | 'streams' | 'selection' | 'nativeChat' | 'tabReconciliation'
  >
) {
  const { getTerminalPaneViewport } = scope.panes
  const { terminalRefs, terminalResume } = scope.streams
  const { activeHandleRef } = scope.selection
  const { showNativeChatRef } = scope.nativeChat
  const { terminalLastRows, rememberTerminalLastRows } = scope.tabReconciliation
  const keepTerminalLastRows = useCallback(
    (handle: string) => {
      const screen = terminalResume.hasDrawn(handle)
        ? terminalRefs.current.get(handle)?.screenRows?.()
        : null
      if (screen && screen.data.length <= MAX_KEPT_SCREEN_CHARS) {
        rememberTerminalLastRows({ handle, savedAt: Date.now(), ...screen })
      }
    },
    [rememberTerminalLastRows, terminalRefs, terminalResume]
  )
  // A layout cleanup: it still finds the terminals, which the screen's root clears as it goes.
  useLayoutEffect(() => {
    const keepAll = () =>
      terminalRefs.current.forEach((_ref, handle) => keepTerminalLastRows(handle))
    const stopWatching = onPageLeaving(keepAll)
    return () => {
      stopWatching()
      keepAll()
    }
  }, [keepTerminalLastRows, terminalRefs])
  const lastRowsRef = useRef(terminalLastRows)
  useLayoutEffect(() => {
    lastRowsRef.current = terminalLastRows
  })
  const drawTerminalLastRows = useCallback(
    (handle: string) => {
      const last = lastRowsRef.current.find((rows) => rows.handle === handle)
      const ref = terminalRefs.current.get(handle)
      const chatCovers = showNativeChatRef.current && handle === activeHandleRef.current
      if (last && ref && !chatCovers && !terminalResume.hasDrawn(handle)) {
        terminalResume.setShowsLastRows(handle, true)
        const { cols, rows, data: initialData } = last
        const frame = getTerminalPaneViewport(handle).terminalFrameRef.current
        ref.init({ cols, rows, initialData, frame })
      }
    },
    [activeHandleRef, getTerminalPaneViewport, showNativeChatRef, terminalRefs, terminalResume]
  )
  return { keepTerminalLastRows, drawTerminalLastRows }
}
