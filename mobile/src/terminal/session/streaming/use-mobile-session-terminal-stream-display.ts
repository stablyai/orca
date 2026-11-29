import { useCallback, useEffect, useRef } from 'react'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { terminalDisplayModeSet } from '../mobile-session-terminal-operations'
import {
  getPreferredTerminalDisplayMode,
  hydratePreferredTerminalDisplayModes,
  setPreferredTerminalDisplayMode,
  terminalDisplayModeScopeKey
} from '../pane-layout/terminal-preferred-display-mode'
import { useMobileNativeChatTerminalStream } from '../../../session/native-chat/conversation/use-mobile-native-chat-terminal-stream'
import type { MobileSessionTerminalSubscriptionModel } from './use-mobile-session-terminal-subscription'

export function useMobileSessionTerminalStreamDisplay(
  scope: MobileSessionTerminalSubscriptionModel
) {
  const {
    hostId,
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
    activeSessionTab,
    nativeChatInputLeaseReady,
    showNativeChat,
    unsubscribeTerminal,
    subscribeToTerminal
  } = scope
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

  const executionHost = useWorkspaceExecutionHost()
  useEffect(() => {
    void hydratePreferredTerminalDisplayModes()
  }, [])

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
      const scopeKey = terminalDisplayModeScopeKey(hostId, executionHost, handle)
      const previousPreference = getPreferredTerminalDisplayMode(scopeKey)
      setPreferredTerminalDisplayMode(scopeKey, next === 'auto' ? 'phone' : 'desktop')
      const viewport = getTerminalPaneViewport?.(handle).viewportRef.current ?? viewportRef.current
      toggleInFlightRef.current.add(handle)
      try {
        const result = await terminalDisplayModeSet.request(client, {
          terminal: handle,
          mode: next,
          // Requesting auto explicitly takes the input floor and phone dimensions.
          ...(deviceTokenRef.current
            ? { client: { id: deviceTokenRef.current, type: 'mobile' as const } }
            : {}),
          // Measure viewport live so pre-measure subscriptions can switch to auto successfully.
          ...(viewport && next === 'auto' ? { viewport } : {})
        })
        if (!terminalDisplayModeSet.interpret(result).accepted) {
          setPreferredTerminalDisplayMode(scopeKey, previousPreference)
        }
      } catch {
        setPreferredTerminalDisplayMode(scopeKey, previousPreference)
      } finally {
        toggleInFlightRef.current.delete(handle)
      }
    },
    [client, executionHost, hostId, terminalModes]
  )
  return {
    nativeChatStream,
    toggleInFlightRef,
    toggleDisplayMode
  }
}

export type MobileSessionTerminalStreamDisplayModel = MobileSessionTerminalSubscriptionModel &
  ReturnType<typeof useMobileSessionTerminalStreamDisplay>
