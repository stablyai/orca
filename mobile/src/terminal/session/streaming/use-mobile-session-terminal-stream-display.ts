import { useRef, useCallback } from 'react'
import { terminalDisplayModeSet } from '../mobile-session-terminal-operations'
import {
  saveTerminalDisplayModeChoice,
  useSyncShellTerminalDisplayModes
} from '../../../storage/terminal-display-mode-preferences'
import { terminalTabIdForHandle } from './terminal-display-mode-restore'
import { useMobileNativeChatTerminalStream } from '../../../session/native-chat/conversation/use-mobile-native-chat-terminal-stream'
import type { MobileSessionTerminalSubscriptionModel } from './use-mobile-session-terminal-subscription'

type MobileSessionTerminalStreamDisplayScope = Pick<
  MobileSessionTerminalSubscriptionModel,
  | 'client'
  | 'activeHandle'
  | 'coveredStreamRevision'
  | 'terminalModes'
  | 'deviceTokenRef'
  | 'viewportRef'
  | 'getTerminalPaneViewport'
  | 'terminalUnsubsRef'
  | 'subscribingHandlesRef'
  | 'leaseOnlyHandlesRef'
  | 'webReadyHandlesRef'
  | 'activeSessionTab'
  | 'nativeChatInputLeaseReady'
  | 'showNativeChat'
  | 'unsubscribeTerminal'
  | 'subscribeToTerminal'
>

export function useMobileSessionTerminalStreamDisplay(
  scope: MobileSessionTerminalStreamDisplayScope
) {
  const {
    hostId,
    worktreeId,
    client,
    activeHandle,
    coveredStreamRevision,
    terminalModes,
    deviceTokenRef,
    viewportRef,
    getTerminalPaneViewport,
    terminalUnsubsRef,
    subscribingHandlesRef,
    leaseOnlyHandlesRef,
    webReadyHandlesRef,
    sessionTabsRef,
    activeSessionTab,
    nativeChatInputLeaseReady,
    showNativeChat,
    unsubscribeTerminal,
    subscribeToTerminal
  } = scope
  useSyncShellTerminalDisplayModes()
  const nativeChatStream = useMobileNativeChatTerminalStream({
    showNativeChat,
    activeHandle,
    activeTabType: activeSessionTab?.type ?? null,
    leaseReady: nativeChatInputLeaseReady,
    streamRevision: coveredStreamRevision,
    subscriptionsRef: terminalUnsubsRef,
    subscribingRef: subscribingHandlesRef,
    leaseOnlyRef: leaseOnlyHandlesRef,
    webReadyRef: webReadyHandlesRef,
    subscribe: subscribeToTerminal,
    unsubscribe: unsubscribeTerminal
  })

  const toggleInFlightRef = useRef<Set<string>>(new Set())
  const toggleDisplayMode = useCallback(
    async (handle: string) => {
      if (!client) {
        return
      }
      if (toggleInFlightRef.current.has(handle)) {
        return
      }
      const current = terminalModes.get(handle) ?? 'auto'
      // Phone is observed state; request auto or desktop rather than persisting it.
      const next: 'auto' | 'desktop' =
        current === 'auto' || current === 'phone' ? 'desktop' : 'auto'
      const viewport = getTerminalPaneViewport?.(handle).viewportRef.current ?? viewportRef.current
      const tabId = terminalTabIdForHandle(sessionTabsRef?.current, handle, activeSessionTab)
      toggleInFlightRef.current.add(handle)
      try {
        const response = await terminalDisplayModeSet.request(client, {
          terminal: handle,
          mode: next,
          // Requesting auto explicitly takes the input floor and phone dimensions.
          ...(deviceTokenRef.current
            ? { client: { id: deviceTokenRef.current, type: 'mobile' as const } }
            : {}),
          // Measure viewport live so pre-measure subscriptions can switch to auto successfully.
          ...(viewport && next === 'auto' ? { viewport } : {})
        })
        if (!terminalDisplayModeSet.interpret(response).accepted) {
          return
        }
        void saveTerminalDisplayModeChoice(hostId, worktreeId, tabId, next)
      } catch {
        // Mode change failed — server state unchanged, UI stays in sync.
      } finally {
        toggleInFlightRef.current.delete(handle)
      }
    },
    [
      activeSessionTab,
      client,
      deviceTokenRef,
      getTerminalPaneViewport,
      hostId,
      sessionTabsRef,
      terminalModes,
      viewportRef,
      worktreeId
    ]
  )
  return {
    nativeChatStream,
    toggleInFlightRef,
    toggleDisplayMode
  }
}

export type MobileSessionTerminalStreamDisplayModel = MobileSessionTerminalSubscriptionModel &
  ReturnType<typeof useMobileSessionTerminalStreamDisplay>
