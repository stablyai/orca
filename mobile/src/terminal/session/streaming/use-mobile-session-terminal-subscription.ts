import { useCallback, useEffect } from 'react'
import * as nativeChatTerminalStream from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import {
  createPreferredPhoneModeReasserter,
  hydratePreferredTerminalDisplayModes,
  terminalDisplayModeScopeKey
} from '../pane-layout/terminal-preferred-display-mode'
import {
  createMobileTerminalStreamLifetime,
  subscribeMobileTerminalSafely
} from './mobile-terminal-stream-subscribe'
import { mobileTerminalSnapshotByteBudget } from './terminal-snapshot-byte-budget'
import {
  handleTerminalResizedEvent,
  handleTerminalScrollbackEvent
} from './terminal-stream-snapshot-events'
import { updateTerminalCwdFromStreamEvent } from './terminal-stream-cwd'
import * as terminalOutput from '../../output-flow/terminal-output-ack'
import { acceptTerminalLayoutSeq, terminalDisplayModeAdopter } from './terminal-stream-layout'
import { createTerminalStreamResumeCursor } from './terminal-stream-resume'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'

const snapshotByteBudget = mobileTerminalSnapshotByteBudget()

export function useMobileSessionTerminalSubscription(
  scope: MobileSessionTerminalSubscriptionFoundationModel
) {
  const {
    hostId,
    client,
    clientId,
    setTerminalModes,
    terminalCwdRef,
    getTerminalPaneViewport,
    terminalUnsubsRef,
    subscribingHandlesRef,
    leaseOnlyHandlesRef,
    initializedHandlesRef,
    terminalResume,
    terminalDiagnosticsRef,
    viewportResubscribeBudgetRef,
    webReadyHandlesRef,
    activeHandleRef,
    subscribeSeqRef,
    layoutSeqRef,
    scheduleDelayedAction,
    showToast,
    markNativeChatInputLeaseReady,
    showNativeChatRef,
    getTerminalRef,
    unsubscribeTerminal,
    unsubscribeTerminalRef,
    signalTerminalInventoryRecovery
  } = scope
  const executionHost = useWorkspaceExecutionHost()
  useEffect(() => {
    void hydratePreferredTerminalDisplayModes()
  }, [])
  const subscribeToTerminal = useCallback(
    (handle: string): boolean => {
      const { viewportRef, viewportMeasuredRef, terminalFrameRef } =
        getTerminalPaneViewport?.(handle) ?? scope
      const diagnostics = terminalDiagnosticsRef.current
      const logSkippedGate = (reason: string) =>
        diagnostics.streamSkipped(handle, reason, handle === activeHandleRef.current)
      if (!client) {
        logSkippedGate('no-client')
        return false
      }
      if (clientId === null) {
        logSkippedGate('no-client-identity')
        return false
      }
      if (terminalUnsubsRef.current.has(handle)) {
        logSkippedGate('already-subscribed')
        return false
      }
      if (subscribingHandlesRef.current.has(handle)) {
        logSkippedGate('subscribe-in-flight')
        return false
      }
      const covered = nativeChatTerminalStream.isTerminalCoveredByNativeChat(
        showNativeChatRef.current,
        activeHandleRef.current,
        handle
      )
      // Covered chat can hold a lease without a mounted WebView; gate readiness only for rendered terminals.
      if (!covered) {
        const ref = getTerminalRef(handle)
        // Under another screen only native chat's input lease, which carries no output, may subscribe.
        if (!ref || !scope.routeShownRef.current) {
          logSkippedGate(ref ? 'route-covered' : 'no-webview-ref')
          return false
        }
        if (!webReadyHandlesRef.current.has(handle)) {
          logSkippedGate('webview-not-ready')
          return false
        }
        const frame = terminalFrameRef.current
        if (!viewportMeasuredRef.current) {
          // Wait for first frame layout: document ready can arrive before its fitted dimensions.
          if (!frame) {
            logSkippedGate('frame-not-laid-out')
            return false
          }
          // Use the document’s measured cell box so the host serializes scrollback at phone dimensions.
          const dims = ref.fitDimensions(frame)
          diagnostics.viewportMeasured(handle, dims, frame.height)
          if (dims) {
            viewportRef.current = dims
            viewportMeasuredRef.current = true
          }
        }
      }

      subscribingHandlesRef.current.add(handle)
      if (covered) {
        leaseOnlyHandlesRef.current.add(handle)
      } else {
        leaseOnlyHandlesRef.current.delete(handle)
      }
      const seq = (subscribeSeqRef.current.get(handle) ?? 0) + 1
      subscribeSeqRef.current.set(handle, seq)
      diagnostics.streamArmed(handle, seq, viewportRef.current)
      const sentViewport = nativeChatTerminalStream.mobileNativeChatSubscribeViewport(
        covered,
        viewportRef.current
      )

      const lifetime = createMobileTerminalStreamLifetime({
        isSubscriptionCurrent: () => subscribeSeqRef.current.get(handle) === seq,
        currentTerminal: () => getTerminalRef(handle),
        scheduleDelayedAction,
        onEnd: () => {
          unsubscribeTerminalRef.current(handle)
          signalTerminalInventoryRecovery()
        }
      })

      // Lease-only streams carry no output, so only a rendered terminal asks for credit.
      const outputAck = terminalOutput.createTerminalOutputAck({
        client,
        capabilities: nativeChatTerminalStream.mobileNativeChatTerminalCapabilities(covered),
        terminal: covered ? undefined : getTerminalRef(handle),
        isCurrent: lifetime.isCurrent
      })
      const canResume = outputAck.capabilities.outputAck === 1
      const resume = createTerminalStreamResumeCursor(terminalResume, handle, canResume)

      // A path switch replays this listener on a new stream whose snapshot covers output the old one never delivered.
      const snapshotStreamIdRef: { current: unknown } = { current: undefined }

      const adoptDisplayMode = terminalDisplayModeAdopter(setTerminalModes, handle)
      const preferredMode = createPreferredPhoneModeReasserter({
        scopeKey: terminalDisplayModeScopeKey(hostId, executionHost, handle),
        handle,
        client,
        clientId,
        covered,
        getViewport: () =>
          viewportRef.current ??
          (terminalFrameRef.current
            ? (getTerminalRef(handle)?.fitDimensions(terminalFrameRef.current) ?? null)
            : null),
        isCurrent: lifetime.isCurrent,
        adoptDisplayMode
      })
      const snapshotEventCtx = {
        handle,
        seq,
        snapshotStreamIdRef,
        sentViewport,
        viewportRef,
        viewportMeasuredRef,
        terminalFrameRef,
        terminalCwdRef,
        initializedHandlesRef,
        subscribeSeqRef,
        terminalUnsubsRef,
        viewportResubscribeBudgetRef,
        diagnostics,
        resume,
        lifetime,
        preferredMode,
        getTerminalRef,
        unsubscribeTerminal,
        subscribeToTerminal,
        scheduleDelayedAction,
        showToast
      }

      // Send viewport in subscribe so host fitting precedes snapshot serialization without a focus/fit race.
      const stopStream = subscribeMobileTerminalSafely(
        client,
        {
          terminal: handle,
          client: { id: clientId, type: 'mobile' as const },
          viewport: sentViewport,
          capabilities: outputAck.capabilities,
          ...resume.params,
          // Omit absent native budgets to preserve older hosts’ subscribe shape.
          ...(snapshotByteBudget === undefined ? {} : { snapshotByteBudget })
        },
        (result) => {
          if (!lifetime.isCurrent()) {
            return
          }
          const data = result as Record<string, unknown>
          diagnostics.firstStreamEvent(handle, seq, data.type)
          if (data.type === 'end' || data.type === 'error') {
            resume.ended(data.type)
            lifetime.end()
            return
          }
          if (data.type === 'subscribed') {
            acceptTerminalLayoutSeq(layoutSeqRef.current, handle, data)
            outputAck.start(data)
            if (resume.subscribed(data)) {
              initializedHandlesRef.current.add(handle)
              snapshotStreamIdRef.current = data.streamId
              preferredMode.adoptInitial(data.displayMode)
            }
            markNativeChatInputLeaseReady(handle)
            return
          }
          // Covered streams keep input ownership without changing hidden xterm state; returning view gets fresh history.
          if (
            nativeChatTerminalStream.isTerminalCoveredByNativeChat(
              showNativeChatRef.current,
              activeHandleRef.current,
              handle
            )
          ) {
            resume.output(data, false)
            // Ack output dropped unwritten too, or the host's window leaks and the stream stalls.
            outputAck.owe(data)?.()
            return
          }
          if (!acceptTerminalLayoutSeq(layoutSeqRef.current, handle, data)) {
            return
          }
          const eventSeq = typeof data.seq === 'number' ? data.seq : null
          if (data.type === 'scrollback') {
            handleTerminalScrollbackEvent(snapshotEventCtx, data, eventSeq)
          } else if (data.type === 'metadata') {
            updateTerminalCwdFromStreamEvent(handle, data, terminalCwdRef.current)
          } else if (data.type === 'data') {
            updateTerminalCwdFromStreamEvent(handle, data, terminalCwdRef.current)
            resume.output(data, getTerminalRef(handle) !== undefined)
            terminalOutput.writeTerminalStreamOutput({
              handle,
              chunk: data.chunk as string,
              terminal: getTerminalRef(handle),
              initialized: initializedHandlesRef.current.has(handle),
              settle: outputAck.owe(data)
            })
          } else if (data.type === 'resized') {
            handleTerminalResizedEvent(snapshotEventCtx, data, eventSeq)
          }
        },
        lifetime.end
      )

      const unsub = lifetime.wrapUnsubscribe(() => {
        // Read the count once this stream stops applying; a caller that drops initialization first wants a snapshot.
        resume.stop(
          initializedHandlesRef.current.has(handle) && getTerminalRef(handle) !== undefined
        )
        stopStream()
      })
      if (lifetime.isCurrent()) {
        terminalUnsubsRef.current.set(handle, unsub)
      } else {
        unsub()
      }
      subscribingHandlesRef.current.delete(handle)
      return true
    },
    [
      client,
      clientId,
      executionHost,
      getTerminalRef,
      hostId,
      markNativeChatInputLeaseReady,
      scheduleDelayedAction,
      showToast,
      signalTerminalInventoryRecovery
    ]
  )
  return {
    subscribeToTerminal
  }
}

export type MobileSessionTerminalSubscriptionModel =
  MobileSessionTerminalSubscriptionFoundationModel &
    ReturnType<typeof useMobileSessionTerminalSubscription>
