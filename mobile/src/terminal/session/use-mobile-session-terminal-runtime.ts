import {
  terminalPaneViewport,
  resolveTerminalPaneHandles,
  type TerminalPaneViewport
} from './pane-layout/mobile-terminal-pane-layout'
import type { PendingSessionSelection } from '../../session/tabs/pending-session-selection'
import { useState, useRef, useCallback } from 'react'
import type { TerminalFrame } from '../webview/terminal-webview-messages'
import { Keyboard } from 'react-native'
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
import { resolveMobileTerminalInputGate } from '../input-delivery/terminal-input-connection-gate'
import { createInitialSessionAutoCreateState } from './creation/use-initial-session-terminal-autocreate'
import { TerminalViewportResubscribeBudget } from './streaming/mobile-terminal-viewport-resubscribe'
import { MobileTerminalDiagnostics } from './mobile-terminal-diagnostics'
import { useMobileTerminalInventoryRecoveryBridge } from './inventory/use-mobile-terminal-inventory-recovery'
import type { MobileSessionTab, MobileSessionTabType } from '../../session/tabs/mobile-session-tabs'
import type { TerminalGestureInputBucket, TerminalGestureInputQueue } from './mobile-terminal-model'
import type { MobileSessionScreenStateModel } from '../../session/use-mobile-session-screen-state'

type MobileSessionTerminalRuntimeScope = Pick<
  MobileSessionScreenStateModel,
  | 'hostId'
  | 'worktreeId'
  | 'connState'
  | 'client'
  | 'clientId'
  | 'sessionTabs'
  | 'terminals'
  | 'setLiveInputCapture'
  | 'activeHandle'
  | 'activeSessionTabId'
>

export function useMobileSessionTerminalRuntime(scope: MobileSessionTerminalRuntimeScope) {
  const {
    hostId,
    worktreeId,
    connState,
    client,
    clientId,
    sessionTabs,
    terminals,
    setLiveInputCapture,
    activeHandle,
    activeSessionTabId
  } = scope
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
  const visibleTerminalHandles = resolveTerminalPaneHandles(
    activeHandle,
    splitTerminalHandles,
    terminals.map((terminal) => terminal.handle)
  )
  // The controller publishes the committed list, once native chat has had its say.
  const visibleTerminalHandlesRef = useRef<readonly string[]>(visibleTerminalHandles)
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
  const sessionTabActionSheetKeyboardHideSubRef = useRef<ReturnType<
    typeof Keyboard.addListener
  > | null>(null)
  const sessionTabActionSheetRequestSeqRef = useRef(0)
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
  const switchSessionTabRef = useRef<((tab: MobileSessionTab) => void) | null>(null)
  const pendingTerminalActivationAttemptRef = useRef<string | null>(null)
  const handleCreateBrowserRef = useRef<
    ((rawUrl?: string, onBusy?: (ready: Promise<boolean>) => void) => Promise<boolean>) | null
  >(null)
  const terminalInventoryRecoveryScope = JSON.stringify([hostId, worktreeId])
  const { registerTerminalInventoryRecoveryAction, signalTerminalInventoryRecovery } =
    useMobileTerminalInventoryRecoveryBridge(terminalInventoryRecoveryScope)

  const initialSessionAutoCreateRef = useRef(createInitialSessionAutoCreateState())
  const markdownSaveSeqRef = useRef<Map<string, number>>(new Map())
  const markdownSaveInFlightRef = useRef<Set<string>>(new Set())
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
    onSendFailure: handleLiveInputSendFailure,
    connected: connState === 'connected',
    fieldHiddenRef: liveInputHiddenRef,
    liveInputRef,
    sendLiveTerminalInputRef,
    setLiveInputCapture
  })
  const inputGate = resolveMobileTerminalInputGate({
    connState,
    activeHandle,
    activeSessionTabType: activeSessionTab?.type
  })
  const canCompose = inputGate.canCompose
  const canSend = inputGate.canSend && clientId !== null
  const { focusLiveInput, handleTerminalSwipeDown, handleTerminalTap, resetLiveInputFocus } =
    useTerminalLiveInputFocus({
      activeHandleRef,
      canSend,
      dismissKeyboard: () => Keyboard.dismiss(),
      inputRef: liveInputRef,
      lifecycleIdentity: client,
      lifecycleKey: JSON.stringify([hostId, worktreeId, connState]),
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
    ptyModesRef,
    terminalGestureInputBucketsRef,
    terminalGestureInputQueuesRef,
    terminalGestureInputInFlightRef,
    terminalCwdRef,
    initialModesSeenRef,
    deviceTokenRef,
    hostEndpoint,
    setHostEndpoint,
    hostName,
    setHostName,
    clientRef,
    connStateRef,
    viewportRef,
    viewportMeasuredRef,
    terminalPaneViewportsRef,
    getTerminalPaneViewport,
    splitTerminalHandles,
    setSplitTerminalHandles,
    visibleTerminalHandles,
    visibleTerminalHandlesRef,
    routeShownRef,
    terminalRefs,
    liveInputRef,
    liveInputHiddenRef,
    liveInputFocusTimerRef,
    sendLiveTerminalInputRef,
    onLiveInputSendFailureRef,
    sessionTabActionSheetKeyboardHideSubRef,
    sessionTabActionSheetRequestSeqRef,
    dictationRouteContextRef,
    terminalUnsubsRef,
    subscribingHandlesRef,
    explicitOpenHandlesRef,
    leaseOnlyHandlesRef,
    initializedHandlesRef,
    terminalDiagnosticsRef,
    viewportResubscribeBudgetRef,
    webReadyHandlesRef,
    activeHandleRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    pendingBrowserFocusPageIdRef,
    switchSessionTabRef,
    pendingTerminalActivationAttemptRef,
    handleCreateBrowserRef,
    initialSessionAutoCreateRef,
    markdownSaveSeqRef,
    markdownSaveInFlightRef,
    subscribeSeqRef,
    delayedActionTimersRef,
    layoutSeqRef,
    terminalFrameRef,
    activeSessionTab,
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
    handleTerminalTap,
    handleTerminalSwipeDown,
    resetLiveInputFocus,
    terminalInventoryRecoveryScope,
    registerTerminalInventoryRecoveryAction,
    signalTerminalInventoryRecovery,
    getLiveInteractionGeneration: getLiveInputInteractionGeneration
  }
}

export type MobileSessionTerminalRuntimeModel = MobileSessionScreenStateModel &
  ReturnType<typeof useMobileSessionTerminalRuntime>
