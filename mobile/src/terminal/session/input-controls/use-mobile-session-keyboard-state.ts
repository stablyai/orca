import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useEffect, useCallback } from 'react'
import {
  measuredSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../../../platform/keyboard/keyboard-occlusion'
import { useTerminalViewportRefit } from '../../viewport/terminal-viewport-refit'
import { removeCustomKey, type CustomKey } from '../../key-input/terminal-custom-keys'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { writeLastVisitedWorktree } from '../../../worktree/navigation/last-visited-worktree-by-host'

export type MobileSessionKeyboardScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'terminalState'
  | 'terminalPreferences'
  | 'keyPreferences'
  | 'connectionRefs'
  | 'panes'
  | 'streams'
  | 'selection'
  | 'nativeChat'
  | 'subscriptions'
  | 'terminalSubscriber'
>

export function useMobileSessionKeyboardState(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'terminalState'
    | 'terminalPreferences'
    | 'keyPreferences'
    | 'connectionRefs'
    | 'panes'
    | 'streams'
    | 'selection'
    | 'nativeChat'
    | 'subscriptions'
    | 'terminalSubscriber'
  >
) {
  const { hostId, worktreeId } = scope.route
  const { connState } = scope.connection
  const { terminals } = scope.terminalState
  const { terminalTextScale, terminalFontStyle } = scope.terminalPreferences
  const { setCustomKeys } = scope.keyPreferences
  const { deviceTokenRef, clientRef } = scope.connectionRefs
  const {
    viewportRef,
    viewportMeasuredRef,
    visibleTerminalHandlesRef,
    terminalPaneViewportsRef,
    terminalFrameRef
  } = scope.panes
  const { terminalRefs, terminalUnsubsRef } = scope.streams
  const { activeHandleRef } = scope.selection
  const { showNativeChatRef } = scope.nativeChat
  const { unsubscribeTerminal } = scope.subscriptions
  const { subscribeToTerminal } = scope.terminalSubscriber
  const {
    notifyTerminalFrameHeight,
    notifyTerminalFrameWidth,
    notifyKeyboardVisibility,
    notifyTerminalCellBoxChange
  } = useTerminalViewportRefit({
    activeHandleRef,
    visibleTerminalHandlesRef,
    terminalPaneViewportsRef,
    terminalRefs,
    terminalUnsubsRef,
    terminalFrameRef,
    viewportRef,
    viewportMeasuredRef,
    nativeChatCoveredRef: showNativeChatRef,
    clientRef,
    deviceTokenRef,
    connState,
    tabStripVisible: terminals.length > 1,
    fontMetricsKey: `${terminalTextScale}/${terminalFontStyle.font}/${terminalFontStyle.lineHeight}/${terminalFontStyle.weight}`,
    unsubscribeTerminal,
    subscribeToTerminal
  })

  // Use the keyboard seam because web Keyboard emits nothing; visibility goes out with the event, before the lift renders, so refits defer while it opens.
  useEffect(() => {
    notifyKeyboardVisibility((measuredSoftKeyboardHeight() ?? 0) > 0)
    return subscribeSoftKeyboard(
      () => notifyKeyboardVisibility(true),
      () => notifyKeyboardVisibility(false)
    )
  }, [notifyKeyboardVisibility])

  const executionHost = useWorkspaceExecutionHost()
  useEffect(() => {
    if (hostId && worktreeId) {
      void writeLastVisitedWorktree({ hostId, worktreeId, executionHost })
    }
  }, [hostId, worktreeId, executionHost])

  const handleDeleteCustomKey = useCallback(async (key: CustomKey) => {
    try {
      setCustomKeys(await removeCustomKey(key.id))
    } catch (error) {
      console.warn('[custom-keys] the store would not take this removal', error)
    }
  }, [])
  return {
    notifyTerminalFrameHeight,
    notifyTerminalFrameWidth,
    notifyKeyboardVisibility,
    notifyTerminalCellBoxChange,
    handleDeleteCustomKey
  }
}
