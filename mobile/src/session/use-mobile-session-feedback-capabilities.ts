import { useState, useRef, useCallback, useEffect, useLayoutEffect } from 'react'
import { toastContent, type ToastContent } from '../components/feedback/toast-content'
import { AccessibilityInfo, Animated, Easing, Platform } from 'react-native'
import { translate } from '../i18n/mobile-i18n'
import { reconcileMobileSessionCreateWarningState } from './tabs/mobile-session-create-warning-state'
import type { MobileSessionTerminalRuntimeModel } from '../terminal/session/use-mobile-session-terminal-runtime'
import { NO_MOBILE_BROWSER_HOST_SUPPORT } from '../browser/mobile-browser-host-support'
import type { StructuredAgentSessionHostSupport } from './native-chat/agent-session/mobile-structured-agent-session-host-support'

// As long as an action toast stays elsewhere on the phone.
const TOAST_WITH_ACTION_MS = 5_000
// A strong ease-out both ways; the presentation turns this fade into a short rise.
const TOAST_EASING = Easing.bezier(0.23, 1, 0.32, 1)

export function useMobileSessionFeedbackCapabilities(scope: MobileSessionTerminalRuntimeModel) {
  const {
    client,
    connState,
    initialCreateWarning,
    sessionTabs,
    sessionTabsRef,
    activeSessionTabId,
    activeSessionTabIdRef,
    markdownDocs,
    markdownDocsRef,
    createWarningState,
    setCreateWarningState,
    setToast,
    toastOpacityRef,
    toastHideTimerRef,
    toastSeqRef,
    clientRef,
    connStateRef,
    activeSessionTabTypeRef,
    delayedActionTimersRef,
    activeSessionTab,
    onLiveInputSendFailureRef
  } = scope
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
  useLayoutEffect(() => {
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

  // Words alone, or the shared toast shape with its action (e.g. the update line's Update), held longer to reach it.
  const showToast = useCallback(
    (toast: string | ToastContent, durationMs = 1200): false | void => {
      const content = toastContent(toast)
      const shownMs = content.action ? Math.max(durationMs, TOAST_WITH_ACTION_MS) : durationMs
      if (!mountedRef.current) {
        return false
      }
      const seq = toastSeqRef.current + 1
      toastSeqRef.current = seq
      clearToastHideTimer()
      setToast(content)
      if (content.action) {
        // Its action is something to do, so a screen reader hears it, as useTransientToast does.
        AccessibilityInfo.announceForAccessibility(`${content.message}. ${content.action.label}`)
      }
      Animated.timing(toastOpacityRef.current, {
        toValue: 1,
        duration: 200,
        easing: TOAST_EASING,
        useNativeDriver: Platform.OS !== 'web'
      }).start(({ finished }) => {
        if (!finished || toastSeqRef.current !== seq) {
          return
        }
        toastHideTimerRef.current = setTimeout(() => {
          toastHideTimerRef.current = null
          Animated.timing(toastOpacityRef.current, {
            toValue: 0,
            duration: 150,
            easing: TOAST_EASING,
            useNativeDriver: Platform.OS !== 'web'
          }).start((result) => {
            if (result.finished && toastSeqRef.current === seq) {
              setToast(null)
            }
          })
        }, shownMs)
      })
    },
    [clearToastHideTimer]
  )
  useEffect(() => {
    onLiveInputSendFailureRef.current = (failure) => {
      showToast(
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
  }, [onLiveInputSendFailureRef, showToast])
  return {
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
    browserScreencastSupportedRef,
    reconciledCreateWarningState,
    createWarning,
    clearDelayedActionTimers,
    scheduleDelayedAction,
    clearToastHideTimer,
    showToast
  }
}

export type MobileSessionFeedbackCapabilitiesModel = MobileSessionTerminalRuntimeModel &
  ReturnType<typeof useMobileSessionFeedbackCapabilities>
