import { RESET_AFTER_BYTE_GAP } from '../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { beginExitDrain } from './terminal-multiplex-exit-drain'
import { flushHeldOutput } from './terminal-multiplex-snapshot-lead'
import { answerUndeliveredYieldedQueries } from './terminal-multiplex-yielded-queries'
import {
  releaseAckPendingHoldbackIfDrained,
  releaseAckWindow
} from './terminal-multiplex-ack-window'

export function installMultiplexCleanup(state: TerminalMultiplexConnection): void {
  const { runtime, streams, pendingPtyWaitControllers, emit, signal } = state
  state.detachStream = (streamId: number, endVerdict, releaseRemoteDesktopDriver = true): void => {
    const stream = streams.get(streamId)
    if (!stream) {
      return
    }
    if (stream.exitDrainTimer) {
      clearTimeout(stream.exitDrainTimer)
    } else {
      flushHeldOutput(stream)
      const heldOutputHasGap = !stream.canDrainSnapshotOutput || stream.pendingOutputOverflowed
      if (
        endVerdict === 'exited' &&
        stream.buffering &&
        !stream.outputPaused &&
        (stream.ackOutput || !heldOutputHasGap)
      ) {
        // The pending snapshot won't be published, so none of these bytes are covered.
        stream.buffering = false
        if (heldOutputHasGap) {
          // Overflowed streams end with a repaint of the final screen.
          stream.ackPendingOutputOverflowed = true
          stream.outputBatcher.push(`${RESET_AFTER_BYTE_GAP}\r\n`)
        }
        for (const chunk of stream.pendingOutput) {
          stream.outputBatcher.push(chunk.data, chunk.meta)
        }
        stream.pendingOutput = []
        stream.pendingOutputBytes = 0
      }
      stream.outputBatcher.flush()
      // A failed send during flush may have closed the entire connection.
      if (streams.get(streamId) !== stream) {
        return
      }
      stream.outputBatcher.dispose()
      stream.unsubscribeData()
      stream.unsubscribeResize()
      stream.unsubscribeFit()
      stream.unsubscribeDriver()
      if (
        endVerdict === 'exited' &&
        stream.ackOutput &&
        !stream.outputPaused &&
        !stream.buffering &&
        (stream.ackPendingOutputOverflowed || stream.ackPendingOutput.length > 0)
      ) {
        beginExitDrain(state, stream)
        return
      }
    }
    releaseAckWindow(state, stream)
    stream.ackPendingOutput = []
    stream.ackPendingOutputBytes = 0
    releaseAckPendingHoldbackIfDrained(state, stream)
    stream.ackPendingOutputOverflowed = false
    stream.ackOutputWaited = false
    stream.ackRecoverySnapshotInFlight = false
    stream.ackRecoveryHistoryOwed = false
    stream.ackRecoveryHistoryDeferred = false
    answerUndeliveredYieldedQueries(runtime, stream)
    stream.unregisterBinaryHandler()
    stream.releaseHeldScreen()
    streams.delete(streamId)
    state.flushAllAckPendingOutput()
    // Delete before abort so the released exit-waiter's catch cannot re-detach.
    stream.exitWaiterAbort.abort()
    if (
      stream.isMobile &&
      stream.client?.id &&
      runtime.canReleaseMobilePresence(
        stream.ptyId,
        stream.client.id,
        stream.exitWaiterAbort.signal
      )
    ) {
      runtime.handleMobileUnsubscribe(stream.ptyId, stream.client.id)
    } else if (
      releaseRemoteDesktopDriver &&
      stream.registeredRemoteDesktopDriver &&
      stream.client?.id
    ) {
      // Release width floors only this stream took; passive streams cannot release peers' floors.
      runtime.unregisterRemoteDesktopViewer(stream.ptyId, stream.remoteDesktopSubscriptionKey)
    }
    if (endVerdict) {
      emit({ type: 'end', streamId, verdict: endVerdict })
    }
  }
  state.cancelPendingPtyWaits = (streamId: number): void => {
    const controllers = pendingPtyWaitControllers.get(streamId)
    if (!controllers) {
      return
    }
    pendingPtyWaitControllers.delete(streamId)
    for (const controller of controllers) {
      controller.abort()
    }
  }
  state.cancelAllPendingPtyWaits = (): void => {
    for (const streamId of Array.from(pendingPtyWaitControllers.keys())) {
      state.cancelPendingPtyWaits(streamId)
    }
  }
  state.closeMultiplex = (): void => {
    if (state.closed) {
      return
    }
    state.closed = true
    signal?.removeEventListener('abort', state.cancelAllPendingPtyWaits)
    state.cancelAllPendingPtyWaits()
    const remoteDesktopKeysByPty = new Map<string, string[]>()
    for (const streamId of Array.from(streams.keys())) {
      const stream = streams.get(streamId)
      if (stream?.registeredRemoteDesktopDriver && !stream.isMobile && stream.client?.id) {
        const keys = remoteDesktopKeysByPty.get(stream.ptyId) ?? []
        keys.push(stream.remoteDesktopSubscriptionKey)
        remoteDesktopKeysByPty.set(stream.ptyId, keys)
      }
      state.detachStream(streamId, null, false)
    }
    // Batch same-PTY connection floors so cleanup scans each registry once.
    for (const [ptyId, subscriptionKeys] of remoteDesktopKeysByPty) {
      void runtime.unregisterRemoteDesktopViewers(ptyId, subscriptionKeys)
    }
    state.unregisterControlHandler()
    state.resolveMultiplex()
  }
}
