import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import {
  currentMobileTerminalAgentStatus,
  isMobileTerminalTabRunningAgent
} from '../../../session/tabs/mobile-terminal-tab-agent'
import { useCallback } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import { terminalBufferClear } from '../../host-operations/mobile-terminal-operations'
import { sendMobileTerminalQueryReply } from '../../host-operations/mobile-terminal-query-reply'
import {
  buildTerminalSendParams,
  TERMINAL_INPUT_SEND_OPTIONS
} from '../../input-delivery/terminal-send-request'
import { countTerminalGestureInputSequences } from '../../pointer-input/terminal-gesture-input'
import {
  isGestureMouseTrackingMode,
  TERMINAL_GESTURE_INPUT_BUCKET_CAPACITY,
  TERMINAL_GESTURE_INPUT_MAX_PENDING_SEQUENCES,
  TERMINAL_GESTURE_INPUT_MAX_QUEUE_AGE_MS,
  TERMINAL_GESTURE_INPUT_REFILL_PER_SECOND
} from './terminal-gesture-input-policy'
import type { TerminalGestureInputQueue } from '../mobile-terminal-model'
import type { TerminalRecord as Terminal } from '../inventory/mobile-terminal-records'
import type { TerminalPointerInput } from '../../webview/terminal-webview-contract'
import { failToast } from '../../../components/feedback/fail-toast'

export function useMobileSessionTerminalInput(
  scope: Pick<
    MobileSessionGroups,
    | 'connection'
    | 'connectionRefs'
    | 'streams'
    | 'gestureQueues'
    | 'selection'
    | 'liveInput'
    | 'feedback'
    | 'subscriptions'
    | 'terminalSubscriber'
    | 'tabReconciliation'
    | 'terminalWebview'
  >
) {
  const { client, connState } = scope.connection
  const { sendTerminalOrderedInput } = scope.terminalWebview
  const { ptyModesRef, terminalRefs, terminalUnsubsRef } = scope.streams
  const {
    terminalGestureInputBucketsRef,
    terminalGestureInputQueuesRef,
    terminalGestureInputInFlightRef
  } = scope.gestureQueues
  const { deviceTokenRef, clientRef, connStateRef } = scope.connectionRefs
  const { activeHandleRef, activeSessionTabTypeRef, activeSessionTab } = scope.selection
  const agent = currentMobileTerminalAgentStatus(activeSessionTab)?.agentType
  const openCodeHandle =
    activeSessionTab?.type === 'terminal' &&
    (agent === 'opencode' || agent === 'opencode2') &&
    isMobileTerminalTabRunningAgent(activeSessionTab)
      ? activeSessionTab.terminal
      : null
  const { sendLiveInputClick } = scope.liveInput
  const { showToast } = scope.feedback
  const { hostQueryReplyInputSupportedRef, hostProgramStatusSupportedRef } = scope.tabReconciliation
  const { unsubscribeTerminal } = scope.subscriptions
  const { subscribeToTerminal } = scope.terminalSubscriber
  const allowTerminalGestureInput = useCallback(
    (handle: string, sequenceCount: number): boolean => {
      const now = Date.now()
      const current = terminalGestureInputBucketsRef.current.get(handle) ?? {
        tokens: TERMINAL_GESTURE_INPUT_BUCKET_CAPACITY,
        lastRefillMs: now
      }
      const elapsedSeconds = Math.max(0, now - current.lastRefillMs) / 1000
      const tokens = Math.min(
        TERMINAL_GESTURE_INPUT_BUCKET_CAPACITY,
        current.tokens + elapsedSeconds * TERMINAL_GESTURE_INPUT_REFILL_PER_SECOND
      )

      // Rate-limit control sequences, not WebView messages; one gesture can batch many reports.
      if (tokens < sequenceCount) {
        terminalGestureInputBucketsRef.current.set(handle, { tokens, lastRefillMs: now })
        return false
      }

      terminalGestureInputBucketsRef.current.set(handle, {
        tokens: tokens - sequenceCount,
        lastRefillMs: now
      })
      return true
    },
    []
  )

  const flushTerminalGestureInput = useCallback(
    async (handle: string) => {
      const queued = terminalGestureInputQueuesRef.current.get(handle)
      if (!queued) {
        return
      }
      if (queued.timer) {
        clearTimeout(queued.timer)
        queued.timer = null
      }
      if (terminalGestureInputInFlightRef.current.has(handle)) {
        return
      }

      terminalGestureInputQueuesRef.current.delete(handle)
      const isActive =
        handle === activeHandleRef.current && activeSessionTabTypeRef.current === 'terminal'
      const isFresh = Date.now() - queued.lastUpdatedMs <= TERMINAL_GESTURE_INPUT_MAX_QUEUE_AGE_MS
      const rpc = clientRef.current
      if (!rpc || connStateRef.current !== 'connected' || !isActive || !isFresh) {
        return
      }

      terminalGestureInputInFlightRef.current.add(handle)
      let admitted = false
      const advance = () => {
        if (admitted) {
          return
        }
        admitted = true
        terminalGestureInputInFlightRef.current.delete(handle)
        if (terminalGestureInputQueuesRef.current.has(handle)) {
          void flushTerminalGestureInput(handle)
        }
      }
      try {
        // Drop queued gesture arrows on disconnect so reconnect cannot move the TUI long after the swipe.
        terminalRefs.current.get(handle)?.resetPredictiveEcho?.()
        await sendTerminalOrderedInput(
          rpc,
          buildTerminalSendParams({
            terminal: handle,
            text: queued.bytes,
            enter: false,
            deviceToken: deviceTokenRef.current
          }),
          TERMINAL_INPUT_SEND_OPTIONS,
          {
            onAdmission: advance,
            openCodeScroll: handle === openCodeHandle,
            gestureDeadline: queued.lastUpdatedMs + TERMINAL_GESTURE_INPUT_MAX_QUEUE_AGE_MS,
            isCurrent: () =>
              clientRef.current === rpc &&
              handle === activeHandleRef.current &&
              activeSessionTabTypeRef.current === 'terminal'
          }
        )
      } catch {
        // Transient failure
      } finally {
        if (!admitted) {
          terminalGestureInputInFlightRef.current.delete(handle)
          const next = terminalGestureInputQueuesRef.current.get(handle)
          if (next) {
            if (Date.now() - next.lastUpdatedMs > TERMINAL_GESTURE_INPUT_MAX_QUEUE_AGE_MS) {
              if (next.timer) {
                clearTimeout(next.timer)
              }
              terminalGestureInputQueuesRef.current.delete(handle)
            } else {
              void flushTerminalGestureInput(handle)
            }
          }
        }
      }
    },
    [sendTerminalOrderedInput, openCodeHandle]
  )

  const enqueueTerminalGestureInput = useCallback(
    (handle: string, bytes: string, sequenceCount: number) => {
      const now = Date.now()
      const current = terminalGestureInputQueuesRef.current.get(handle)
      if (
        current &&
        current.sequenceCount + sequenceCount <= TERMINAL_GESTURE_INPUT_MAX_PENDING_SEQUENCES
      ) {
        current.bytes += bytes
        current.sequenceCount += sequenceCount
        current.lastUpdatedMs = now
        if (!terminalGestureInputInFlightRef.current.has(handle)) {
          void flushTerminalGestureInput(handle)
        }
        return
      }

      if (current) {
        if (current.timer) {
          clearTimeout(current.timer)
        }
        if (!terminalGestureInputInFlightRef.current.has(handle)) {
          void flushTerminalGestureInput(handle)
        } else {
          // Merge beyond the soft cap rather than losing bytes; the in-flight flush drains the appended queue.
          current.bytes += bytes
          current.sequenceCount += sequenceCount
          current.lastUpdatedMs = now
          return
        }
      }

      const queued: TerminalGestureInputQueue = {
        bytes,
        sequenceCount,
        timer: null,
        lastUpdatedMs: now
      }
      terminalGestureInputQueuesRef.current.set(handle, queued)
      if (!terminalGestureInputInFlightRef.current.has(handle)) {
        void flushTerminalGestureInput(handle)
      }
    },
    [flushTerminalGestureInput]
  )

  const handleTerminalInput = useCallback(
    async (handle: string, bytes: string, input?: TerminalPointerInput) => {
      if (!client || connState !== 'connected' || bytes.length === 0) {
        return
      }
      if (handle !== activeHandleRef.current || activeSessionTabTypeRef.current !== 'terminal') {
        return
      }
      const modes = ptyModesRef.current.get(handle)
      // Validate and rate-limit mouse reports because WebView gestures can become remote PTY input.
      if (!modes?.altScreen && !isGestureMouseTrackingMode(modes?.mouseTrackingMode)) {
        return
      }
      const sequenceCount = countTerminalGestureInputSequences(bytes)
      if (sequenceCount == null) {
        return
      }
      if (input?.click) {
        // A deliberate click must survive wheel limits and follow text queued for the old cursor.
        void sendLiveInputClick(handle, bytes)
        return
      }
      if (!allowTerminalGestureInput(handle, sequenceCount)) {
        return
      }
      enqueueTerminalGestureInput(handle, bytes, sequenceCount)
    },
    [allowTerminalGestureInput, client, connState, enqueueTerminalGestureInput, sendLiveInputClick]
  )

  const handleTerminalQueryReply = useCallback((handle: string, bytes: string) => {
    void sendMobileTerminalQueryReply({
      bytes,
      client: clientRef.current,
      clientId: deviceTokenRef.current,
      connected: connStateRef.current === 'connected',
      handle,
      hostSupportsQueryReplyInput: hostQueryReplyInputSupportedRef.current,
      hostSupportsProgramStatus: hostProgramStatusSupportedRef.current,
      subscribedTerminals: terminalUnsubsRef.current
    })
  }, [])

  async function handleClearTerminal(target: Terminal) {
    if (!client) {
      return
    }
    // Why: only a different client is stale; the WebView handle is rebuilt on re-render and a path cutover keeps the same host.
    const isCurrent = () => clientRef.current === client
    try {
      const response = await terminalBufferClear.request(
        client,
        { terminal: target.handle },
        { failWhenDisconnected: true }
      )
      if (!isCurrent()) {
        return
      }
      if (terminalBufferClear.interpret(response) !== true) {
        failToast(
          showToast,
          translate('session.useTerminalInput.clearFailed', "Couldn't clear terminal"),
          1500
        )
        return
      }
      // Why: an unsubscribed tab draws a fresh snapshot when it next subscribes; subscribing it here would leak a background stream.
      if (terminalUnsubsRef.current.has(target.handle)) {
        unsubscribeTerminal(target.handle)
        subscribeToTerminal(target.handle)
      }
      showToast(translate('session.useTerminalInput.cleared', 'Terminal cleared'))
    } catch {
      if (isCurrent()) {
        failToast(
          showToast,
          translate('session.useTerminalInput.clearFailed', "Couldn't clear terminal"),
          1500
        )
      }
    }
  }
  return {
    allowTerminalGestureInput,
    flushTerminalGestureInput,
    enqueueTerminalGestureInput,
    handleTerminalInput,
    handleTerminalQueryReply,
    handleClearTerminal
  }
}
