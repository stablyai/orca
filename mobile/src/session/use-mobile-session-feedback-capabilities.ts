import type { MobileSessionGroups } from './mobile-session-groups'
import { useState, useRef, useCallback, useEffect } from 'react'
import { MOTION_ROLES } from '../components/motion/motion-roles'
import { toastContent, type ToastContent } from '../components/feedback/toast-content'
import { translate } from '../i18n/mobile-i18n'
import { reconcileMobileSessionCreateWarningState } from './tabs/mobile-session-create-warning-state'
import { NO_MOBILE_BROWSER_HOST_SUPPORT } from '../browser/mobile-browser-host-support'
import type { StructuredAgentSessionHostSupport } from './native-chat/agent-session/mobile-structured-agent-session-host-support'
import { failToast } from '../components/feedback/fail-toast'
import { terminalAsks, terminalQuestionSeen } from '../terminal/input-delivery/terminal-question'

// As long as toasts stay elsewhere on the phone.
const TOAST_MS = 3_000
const TOAST_WITH_ACTION_MS = 5_000

export function useMobileSessionFeedbackCapabilities(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'documents'
    | 'creation'
    | 'toastState'
    | 'connectionRefs'
    | 'selection'
    | 'liveInput'
    | 'deferredActions'
  >
) {
  const { client, connState } = scope.connection
  const { initialCreateWarning } = scope.route
  const { sessionTabs, sessionTabsRef, activeSessionTabId, activeSessionTabIdRef } = scope.tabState
  const { markdownDocs, markdownDocsRef } = scope.documents
  const { createWarningState, setCreateWarningState } = scope.creation
  const { setToast, toastHideTimerRef } = scope.toastState
  const { clientRef, connStateRef } = scope.connectionRefs
  const { activeHandleRef, activeSessionTabTypeRef, activeSessionTab } = scope.selection
  const { delayedActionTimersRef } = scope.deferredActions
  const { onLiveInputSendFailureRef } = scope.liveInput
  const [browserScreencastSupported, setBrowserScreencastSupported] = useState<boolean | null>(null)
  const [browserHostSupport, setBrowserHostSupport] = useState(NO_MOBILE_BROWSER_HOST_SUPPORT)
  // Hide history entry when the host cannot serve it rather than opening a dead end.
  const [agentSessionHistorySupported, setAgentSessionHistorySupported] = useState<boolean | null>(
    null
  )
  const [quickCommandsSupported, setQuickCommandsSupported] = useState<boolean | null>(null)
  const [quickCommandAgentPromptMaxLength, setQuickCommandAgentPromptMaxLength] = useState<
    number | null
  >(null)
  // Reuse the shared capability probe so session features cannot diverge across status caches.
  const [agentSessionHostSupport, setAgentSessionHostSupport] =
    useState<StructuredAgentSessionHostSupport | null>(null)
  // Stable handlers read live capabilities after the asynchronous probe resolves.
  const browserScreencastSupportedRef = useRef(browserScreencastSupported)
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  browserScreencastSupportedRef.current = browserScreencastSupported
  // Imperative input callbacks need current refs before commit, not a later passive effect.
  clientRef.current = client
  connStateRef.current = connState
  activeSessionTabTypeRef.current = activeSessionTab?.type ?? null
  sessionTabsRef.current = sessionTabs
  activeSessionTabIdRef.current = activeSessionTabId
  markdownDocsRef.current = markdownDocs
  const reconciledCreateWarningState = reconcileMobileSessionCreateWarningState(
    createWarningState,
    initialCreateWarning
  )
  // Reconcile reused-route warning state before paint so dismissed old feedback cannot flash.
  if (reconciledCreateWarningState !== createWarningState) {
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setCreateWarningState(reconciledCreateWarningState)
  }
  const createWarning = reconciledCreateWarningState.visible

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const clearDelayedActionTimers = useCallback(() => {
    for (const timer of delayedActionTimersRef.current) {
      clearTimeout(timer)
    }
    delayedActionTimersRef.current.clear()
  }, [])

  const scheduleDelayedAction = useCallback((fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      delayedActionTimersRef.current.delete(timer)
      fn()
    }, ms)
    delayedActionTimersRef.current.add(timer)
  }, [])

  const clearToastHideTimer = useCallback(() => {
    if (!toastHideTimerRef.current) {
      return
    }
    clearTimeout(toastHideTimerRef.current)
    toastHideTimerRef.current = null
  }, [])

  // Words alone, or the shared toast shape with its action (e.g. the update line's Update), held longer to reach it. False once the session has gone.
  const showToast = useCallback(
    (toast: string | ToastContent, durationMs = TOAST_MS): boolean => {
      const content = toastContent(toast)
      const shownMs = Math.max(durationMs, content.action ? TOAST_WITH_ACTION_MS : TOAST_MS)
      if (!mountedRef.current) {
        return false
      }
      clearToastHideTimer()
      setToast(content)
      // TransientToast plays the rise and the fade; the toast holds for shownMs once in.
      toastHideTimerRef.current = setTimeout(() => {
        toastHideTimerRef.current = null
        setToast(null)
      }, MOTION_ROLES.toastIn.ms + shownMs)
      return true
    },
    [clearToastHideTimer]
  )
  // Input is never kept for later: a key landing after a reconnect could answer a different question.
  const showNotSent = useCallback(
    () =>
      showToast(translate('session.terminalInput.notSentReconnecting', 'Not sent, reconnecting')),
    [showToast]
  )
  const showNotSentAsking = useCallback(
    () =>
      showToast(
        translate('session.terminalInput.notSentAsking', 'Not sent, the agent has a question')
      ),
    [showToast]
  )
  /** For what was pressed before the agent's question could be read, which it might answer. */
  const refusesUnreadAnswer = useCallback(() => {
    const { current: terminal } = activeHandleRef
    if (terminal === null || terminalQuestionSeen(terminal)) {
      return false
    }
    showNotSentAsking()
    return true
  }, [activeHandleRef, showNotSentAsking])
  const refusesInputWhileReconnecting = useCallback(() => {
    if (connStateRef.current === 'connected') {
      return false
    }
    showNotSent()
    return true
  }, [connStateRef, showNotSent])
  const refusesTerminalInput = useCallback(
    () => refusesInputWhileReconnecting() || refusesUnreadAnswer(),
    [refusesInputWhileReconnecting, refusesUnreadAnswer]
  )
  useEffect(() => {
    onLiveInputSendFailureRef.current = (failure) => {
      if (failure === 'not-connected') {
        showNotSent()
        return
      }
      if (failure === 'refused' && terminalAsks(activeHandleRef.current ?? '')) {
        showNotSentAsking()
        return
      }
      failToast(
        showToast,
        failure === 'input-too-large'
          ? translate(
              'session.useSessionTerminalSendActions.inputTooLarge',
              'Input too large (max 256 KiB)'
            )
          : translate(
              'session.useSessionTerminalSendActions.liveInputInterrupted',
              'Live input interrupted. Field cleared; check the terminal before continuing.'
            ),
        3000
      )
    }
    return () => {
      onLiveInputSendFailureRef.current = () => {}
    }
  }, [activeHandleRef, onLiveInputSendFailureRef, showNotSent, showNotSentAsking, showToast])
  return {
    hostFeatures: {
      browserScreencastSupported,
      setBrowserScreencastSupported,
      browserHostSupport,
      setBrowserHostSupport,
      agentSessionHistorySupported,
      setAgentSessionHistorySupported,
      quickCommandsSupported,
      setQuickCommandsSupported,
      quickCommandAgentPromptMaxLength,
      setQuickCommandAgentPromptMaxLength,
      agentSessionHostSupport,
      setAgentSessionHostSupport,
      browserScreencastSupportedRef
    },
    feedback: {
      reconciledCreateWarningState,
      createWarning,
      clearDelayedActionTimers,
      scheduleDelayedAction,
      clearToastHideTimer,
      showToast,
      refusesInputWhileReconnecting,
      refusesTerminalInput
    }
  }
}
