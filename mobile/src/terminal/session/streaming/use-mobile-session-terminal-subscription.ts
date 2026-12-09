import { useCallback } from 'react'
import * as nativeChatTerminalStream from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import {
  armMobileTerminalSubscription,
  consumeDeferredExplicitOpen,
  noteExplicitTerminalOpen,
  subscribeMobileTerminalSafely,
  type MobileTerminalSubscribeOptions
} from './mobile-terminal-stream-subscribe'
import { mobileTerminalSnapshotByteBudget } from './terminal-snapshot-byte-budget'
import * as terminalOutput from '../../output-flow/terminal-output-ack'
import { acceptTerminalLayoutSeq } from './terminal-stream-layout'
import {
  completeTerminalReplayBarrierAfterWrites,
  handleTerminalStreamSubscribedEvent
} from './terminal-stream-commit'
import { handleRenderedTerminalStreamEvent } from './terminal-stream-rendered-events'
import { createTerminalStreamResumeCursor } from './terminal-stream-resume'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'

const snapshotByteBudget = mobileTerminalSnapshotByteBudget()

export function useMobileSessionTerminalSubscription(
  scope: MobileSessionTerminalSubscriptionFoundationModel
) {
  const {
    client,
    clientId,
    terminalCwdRef,
    getTerminalPaneViewport,
    terminalUnsubsRef,
    subscribingHandlesRef,
    initializedHandlesRef,
    terminalResume,
    terminalRecoveryCoordinator,
    connStateRef,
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
    signalTerminalInventoryRecovery
  } = scope
  const subscribeToTerminal = useCallback(
    (handle: string, options?: MobileTerminalSubscribeOptions): boolean => {
      noteExplicitTerminalOpen(scope, handle, options, subscribeToTerminal)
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

      const { seq, explicitOpenIntent, lifetime, adoptDisplayMode } = armMobileTerminalSubscription(
        scope,
        handle,
        covered,
        signalTerminalInventoryRecovery
      )
      diagnostics.streamArmed(handle, seq, viewportRef.current)
      const sentViewport = nativeChatTerminalStream.mobileNativeChatSubscribeViewport(
        covered,
        viewportRef.current
      )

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
      let snapshotStreamId: unknown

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
            terminalRecoveryCoordinator?.onStreamEndedBeforeCommit(handle, terminalResume)
            lifetime.end()
            return
          }
          if (data.type === 'subscribed') {
            acceptTerminalLayoutSeq(layoutSeqRef.current, handle, data)
            outputAck.start(data)
            handleTerminalStreamSubscribedEvent({
              handle,
              seq,
              data,
              resume,
              terminalResume,
              recoveryCoordinator: terminalRecoveryCoordinator,
              initializedHandles: initializedHandlesRef.current,
              adoptDisplayMode,
              markNativeChatInputLeaseReady,
              getTerminalRef,
              scheduleDelayedAction,
              unsubscribeTerminal,
              subscribeToTerminal,
              isStreamCurrent: lifetime.isCurrent,
              onSnapshotStreamId: (nextStreamId) => {
                snapshotStreamId = nextStreamId
              }
            })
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
            if (data.type === 'metadata' && data.replayEnd === true) {
              completeTerminalReplayBarrierAfterWrites({
                handle,
                seq,
                streamId: data.streamId,
                replayedUnits: typeof data.replayedUnits === 'number' ? data.replayedUnits : null,
                covered: true,
                terminal: undefined,
                resume,
                recoveryCoordinator: terminalRecoveryCoordinator,
                diagnostics,
                connState: connStateRef?.current ?? null,
                isStreamCurrent: lifetime.isCurrent
              })
            } else if (data.type === 'data') {
              resume.output(data, false)
            }
            // Ack output dropped unwritten too, or the host's window leaks and the stream stalls.
            outputAck.owe(data)?.()
            return
          }
          if (!acceptTerminalLayoutSeq(layoutSeqRef.current, handle, data)) {
            return
          }
          const eventSeq = typeof data.seq === 'number' ? data.seq : null
          handleRenderedTerminalStreamEvent({
            handle,
            seq,
            eventSeq,
            data,
            snapshotStreamId,
            setSnapshotStreamId: (nextStreamId) => {
              snapshotStreamId = nextStreamId
            },
            sentViewport,
            viewportRef,
            viewportMeasuredRef,
            terminalFrameRef,
            terminalCwd: terminalCwdRef.current,
            initializedHandles: initializedHandlesRef.current,
            subscribeSeqRef,
            terminalUnsubsRef,
            viewportResubscribeBudget: viewportResubscribeBudgetRef.current,
            diagnostics,
            connState: connStateRef?.current ?? null,
            resume,
            recoveryCoordinator: terminalRecoveryCoordinator,
            outputAck,
            lifetime,
            adoptDisplayMode,
            getTerminalRef,
            unsubscribeTerminal,
            subscribeToTerminal,
            scheduleDelayedAction,
            showToast
          })
        },
        lifetime.end,
        explicitOpenIntent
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
      if (
        lifetime.isCurrent() &&
        consumeDeferredExplicitOpen(scope, handle, explicitOpenIntent.userOpenIntent, covered)
      ) {
        return subscribeToTerminal(handle, { intent: 'user' })
      }
      return true
    },
    [
      client,
      clientId,
      getTerminalRef,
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
