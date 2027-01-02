import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import {
  terminalPaneViewport,
  resolveTerminalPaneHandles,
  type TerminalPaneViewport
} from './pane-layout/mobile-terminal-pane-layout'
import type { SwitchSessionTabOptions } from '../../session/tabs/mobile-session-tab-switching-scope'
import type { PendingSessionSelection } from '../../session/tabs/pending-session-selection'
import { hostOs } from '../../platform/host-os'
import { useState, useRef, useCallback, useSyncExternalStore } from 'react'
import type { TerminalFrame } from '../webview/terminal-webview-messages'
import type { MobileTextInputHandle } from '../../platform/text-input/text-input-handle'
import { useFocusEffect } from 'expo-router'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { TerminalModes, TerminalWebViewHandle } from '../webview/terminal-webview-contract'
import { useTerminalLiveInputFocus } from '../live-input/use-terminal-live-input-focus'
import { reopensFocusedInputWhenKeyboardHidden } from '../keyboard/terminal-live-input-keyboard-reopen'
import type { TerminalLiveInputSender } from '../live-input/terminal-live-input-sender'
import type { TerminalLiveInputFailure } from '../live-input/terminal-live-pending-flush-state'
import { useTerminalLiveInputCommit } from '../live-input/use-terminal-live-input-commit'
import { encodeTerminalKeyForModes } from '../key-input/terminal-key-mode-encoding'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { resolveMobileTerminalInputGate } from '../input-delivery/terminal-input-connection-gate'
import { createInitialSessionAutoCreateState } from './creation/use-initial-session-terminal-autocreate'
import { TerminalViewportResubscribeBudget } from './streaming/mobile-terminal-viewport-resubscribe'
import { TerminalResumeState } from './streaming/terminal-stream-resume'
import { MobileTerminalDiagnostics } from './mobile-terminal-diagnostics'
import { useMobileTerminalInventoryRecoveryBridge } from './inventory/use-mobile-terminal-inventory-recovery'
import type { MobileSessionTab, MobileSessionTabType } from '../../session/tabs/mobile-session-tabs'
import type { TerminalGestureInputBucket, TerminalGestureInputQueue } from './mobile-terminal-model'

export function useMobileSessionTerminalRuntime(
  scope: Pick<
    MobileSessionGroups,
    'route' | 'connection' | 'tabState' | 'terminalState' | 'liveInputDraft'
  >
) {
  const { hostId, worktreeId } = scope.route
  const { connState, presentedConnState, client, clientId } = scope.connection
  const { sessionTabs, activeHandle, activeSessionTabId } = scope.tabState
  const { terminals } = scope.terminalState
  const { setLiveInputCapture } = scope.liveInputDraft
  // Keep pushed terminal modes synchronous for paste without another round trip.
  const ptyModesRef = useRef<Map<string, TerminalModes>>(new Map())
  const terminalGestureInputBucketsRef = useRef<Map<string, TerminalGestureInputBucket>>(new Map())
  const terminalGestureInputQueuesRef = useRef<Map<string, TerminalGestureInputQueue>>(new Map())
  const terminalGestureInputInFlightRef = useRef<Set<string>>(new Set())
  const terminalCwdRef = useRef<Map<string, string>>(new Map())
  const initialModesSeenRef = useRef<Set<string>>(new Set())
  const deviceTokenRef = useRef<string | null>(clientId)
  deviceTokenRef.current = clientId
  // Use state so loaded endpoint hints trigger a render.
  const [hostEndpoint, setHostEndpoint] = useState<string | null>(null)
  const [hostName, setHostName] = useState<string | null>(null)
  const clientRef = useRef<RpcClient | null>(null)
  const connStateRef = useRef<ConnectionState>(connState)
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
    activeHandle,
    splitTerminalHandles,
    terminals.map((terminal) => terminal.handle)
  )
  // The controller publishes the committed list, once native chat has had its say.
  const visibleTerminalHandlesRef = useRef<readonly string[]>(paneTerminalHandles)
  // False while another screen covers the session: no terminal view, recovery paths included, subscribes until it shows.
  const routeShownRef = useRef(true)
  const terminalRefs = useRef<Map<string, TerminalWebViewHandle>>(new Map())
  const liveInputRef = useRef<MobileTextInputHandle>(null)
  const liveInputHiddenRef = useRef(false)
  const liveInputFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sendLiveTerminalInputRef = useRef<TerminalLiveInputSender>(async () => false)
  const onLiveInputSendFailureRef = useRef<(failure: TerminalLiveInputFailure) => void>(() => {})
  const handleLiveInputSendFailure = useCallback((failure: TerminalLiveInputFailure) => {
    onLiveInputSendFailureRef.current(failure)
  }, [])
  // The terminal a dictation started in, so its words land there after a switch.
  const dictationRouteContextRef = useRef<{ readonly handle: string } | null>(null)
  const terminalUnsubsRef = useRef<Map<string, () => void>>(new Map())
  const subscribingHandlesRef = useRef<Set<string>>(new Set())
  // Track explicit user terminal opens across deferred WebView-ready/layout retries until subscribe sends.
  const explicitOpenHandlesRef = useRef<Set<string>>(new Set())
  const leaseOnlyHandlesRef = useRef<Set<string>>(new Set())
  const initializedHandlesRef = useRef<Set<string>>(new Set())
  const terminalDiagnosticsRef = useRef(new MobileTerminalDiagnostics())
  const viewportResubscribeBudgetRef = useRef(new TerminalViewportResubscribeBudget())
  // Wait for web-ready: hidden iOS WebViews can defer JS and otherwise queue init before rendering.
  const webReadyHandlesRef = useRef<Set<string>>(new Set())
  const activeHandleRef = useRef<string | null>(null)
  const activeSessionTabTypeRef = useRef<MobileSessionTabType | null>(null)
  const pendingSelectionRef = useRef<PendingSessionSelection | null>(null)
  const pendingBrowserFocusPageIdRef = useRef<string | null>(null)
  const switchSessionTabRef = useRef<
    ((tab: MobileSessionTab, options?: SwitchSessionTabOptions) => void) | null
  >(null)
  const pendingTerminalActivationAttemptRef = useRef<{ readonly key: string } | null>(null)
  const handleCreateBrowserRef = useRef<
    | ((
        rawUrl?: string,
        onBusy?: (ready: Promise<boolean>) => void,
        tappedLink?: boolean
      ) => Promise<boolean>)
    | null
  >(null)
  // The page a tapped link is opening; while it is the one awaiting focus, its tab saves a way back.
  const linkTabRef = useRef<{ pageId: string | null; onShow: ((tabId: string) => void) | null }>({
    pageId: null,
    onShow: null
  })
  const terminalInventoryRecoveryScope = JSON.stringify([hostId, worktreeId])
  const { registerTerminalInventoryRecoveryAction, signalTerminalInventoryRecovery } =
    useMobileTerminalInventoryRecoveryBridge(terminalInventoryRecoveryScope)

  const initialSessionAutoCreateRef = useRef(createInitialSessionAutoCreateState())
  const markdownSaveSeqRef = useRef<Map<string, number>>(new Map())
  const markdownSaveInFlightRef = useRef<Map<string, Promise<boolean>>>(new Map())
  const subscribeSeqRef = useRef<Map<string, number>>(new Map())
  const delayedActionTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  // Reject stale layout sequences; large gaps reset the mark for fresh subscriptions/server restarts.
  const layoutSeqRef = useRef<Map<string, number>>(new Map())
  // Fit the unrounded measured frame; window height can exceed visible area.
  const terminalFrameRef = useRef<TerminalFrame | null>(null)
  const activeSessionTab = sessionTabs.find((tab) => tab.id === activeSessionTabId) ?? null
  const framesLivePaste = useCallback(
    (handle: string): boolean => ptyModesRef.current.get(handle)?.bracketedPasteMode === true,
    []
  )
  const hostPlatform = useOptionalHostProtocolGates()?.hostPlatform
  // Android and desktop browsers keep caret keys in a visible field.
  const appOwnsCaretKeys = useCallback(
    (handle: string): boolean =>
      hostOs() === 'ios' && ptyModesRef.current.get(handle)?.altScreen === true,
    []
  )
  const encodeSpecialKey = useCallback(
    (handle: string, bytes: string): string =>
      encodeTerminalKeyForModes(bytes, ptyModesRef.current.get(handle), hostPlatform),
    [hostPlatform]
  )
  const {
    clearPendingLiveInputCommit,
    flushPendingLiveInputBeforeExternalSend,
    getLiveInputInteractionGeneration,
    handleLiveInputAccessoryBytes,
    handleLiveInputChange,
    handleLiveInputCompositionEnd,
    handleLiveInputKeyPress,
    handleLiveInputSubmit,
    sendLiveInputClick
  } = useTerminalLiveInputCommit({
    activeHandle,
    activeHandleRef,
    activeSessionTabType: activeSessionTab?.type,
    activeSessionTabTypeRef,
    framesLivePaste,
    appOwnsCaretKeys,
    encodeSpecialKey,
    onSendFailure: handleLiveInputSendFailure,
    connected: connState === 'connected',
    fieldHiddenRef: liveInputHiddenRef,
    liveInputRef,
    sendLiveTerminalInputRef,
    setLiveInputCapture
  })
  const inputGate = resolveMobileTerminalInputGate({
    connState: presentedConnState,
    activeHandle,
    activeSessionTabType: activeSessionTab?.type
  })
  const canCompose = inputGate.canCompose
  const [terminalResume] = useState(() => new TerminalResumeState())
  const showsLastRows = useSyncExternalStore(
    terminalResume.subscribe,
    useCallback(() => terminalResume.showsLastRows(activeHandle), [terminalResume, activeHandle])
  )
  const canSend = inputGate.canSend && clientId !== null && !showsLastRows
  const {
    focusLiveInput,
    handleTerminalTap: focusTerminalTap,
    resetLiveInputFocus
  } = useTerminalLiveInputFocus({
    activeHandleRef,
    canSend,
    inputRef: liveInputRef,
    lifecycleIdentity: client,
    lifecycleKey: JSON.stringify([hostId, worktreeId, presentedConnState]),
    reopenFocusedInputWhenKeyboardHidden: reopensFocusedInputWhenKeyboardHidden(),
    timerRef: liveInputFocusTimerRef
  })
  useFocusEffect(
    useCallback(() => {
      // Expo retains this route while pushed screens are visible.
      return resetLiveInputFocus
    }, [resetLiveInputFocus])
  )
  return {
    hostDetails: {
      hostEndpoint,
      setHostEndpoint,
      hostName,
      setHostName
    },
    connectionRefs: {
      deviceTokenRef,
      clientRef,
      connStateRef
    },
    panes: {
      viewportRef,
      viewportMeasuredRef,
      terminalPaneViewportsRef,
      getTerminalPaneViewport,
      splitTerminalHandles,
      setSplitTerminalHandles,
      visibleTerminalHandlesRef,
      routeShownRef,
      terminalFrameRef
    },
    paneTerminalHandles,
    streams: {
      ptyModesRef,
      terminalCwdRef,
      initialModesSeenRef,
      terminalRefs,
      terminalUnsubsRef,
      subscribingHandlesRef,
      explicitOpenHandlesRef,
      leaseOnlyHandlesRef,
      initializedHandlesRef,
      terminalDiagnosticsRef,
      viewportResubscribeBudgetRef,
      webReadyHandlesRef,
      subscribeSeqRef,
      layoutSeqRef,
      terminalResume,
      showsLastRows
    },
    gestureQueues: {
      terminalGestureInputBucketsRef,
      terminalGestureInputQueuesRef,
      terminalGestureInputInFlightRef
    },
    selection: {
      activeHandleRef,
      activeSessionTabTypeRef,
      pendingSelectionRef,
      pendingBrowserFocusPageIdRef,
      switchSessionTabRef,
      pendingTerminalActivationAttemptRef,
      handleCreateBrowserRef,
      linkTabRef,
      initialSessionAutoCreateRef,
      activeSessionTab
    },
    liveInput: {
      liveInputRef,
      liveInputHiddenRef,
      liveInputFocusTimerRef,
      sendLiveTerminalInputRef,
      onLiveInputSendFailureRef,
      dictationRouteContextRef,
      clearPendingLiveInputCommit,
      flushPendingLiveInputBeforeExternalSend,
      handleLiveInputAccessoryBytes,
      handleLiveInputChange,
      handleLiveInputCompositionEnd,
      handleLiveInputKeyPress,
      handleLiveInputSubmit,
      sendLiveInputClick,
      canCompose,
      canSend,
      focusLiveInput,
      focusTerminalTap,
      resetLiveInputFocus,
      getLiveInteractionGeneration: getLiveInputInteractionGeneration
    },
    inventoryRecovery: {
      terminalInventoryRecoveryScope,
      registerTerminalInventoryRecoveryAction,
      signalTerminalInventoryRecovery
    },
    markdownSaves: {
      markdownSaveSeqRef,
      markdownSaveInFlightRef
    },
    deferredActions: {
      delayedActionTimersRef
    }
  }
}
