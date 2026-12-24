import { parseTerminalAttachmentLaunchResult } from '../../../../../../shared/terminal/pty/lifecycle/terminal-attachment-launch-result'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR } from '../../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import {
  parseTerminalStreamEndVerdict,
  readChannelTerminalStreamEnd
} from '../../../../../../shared/terminal/stream/terminal-stream-end-verdict'
import { shouldHoldE2eRemoteTerminalEnd } from '../diagnostics/remote-runtime-terminal-e2e-control'
import { RemoteRuntimeTerminalFlowController } from '../flow-control/remote-runtime-terminal-flow-controller'
import {
  clearResyncTimer,
  clearSnapshot,
  rejectPendingSnapshotRequest
} from '../../snapshots/remote-terminal-snapshot-lifecycle'
import { disposeRemoteTerminalStreamState } from '../remote-terminal-stream-disposal'
import { TerminalEventStreamIds } from './terminal-event-stream-ids'
import { isTerminalDriverState } from './remote-terminal-multiplex-event'
import type { TerminalMultiplexEvent } from './remote-terminal-multiplex-event'
import { unwrapRuntimeRpcResult } from '../../../rpc/calls/runtime-rpc-result'
import { translate } from '@/i18n/i18n'

type SubscribedCapabilities = {
  ackOutputSourceRanges: boolean
  outputPause: boolean
  outputPauseDropNotice: boolean
  inputAck: boolean
  previewPhoneFit: boolean
  outputCadence: boolean
}

// Why parse: the frame comes off the wire, so a malformed or legacy capabilities value must read as "unsupported".
function parseSubscribedCapabilities(value: unknown): SubscribedCapabilities {
  if (typeof value !== 'object' || value === null) {
    return {
      ackOutputSourceRanges: false,
      outputPause: false,
      outputPauseDropNotice: false,
      inputAck: false,
      previewPhoneFit: false,
      outputCadence: false
    }
  }
  const record: {
    ackOutputSourceRanges?: unknown
    outputPause?: unknown
    outputPauseDropNotice?: unknown
    inputAck?: unknown
    previewPhoneFit?: unknown
    outputCadence?: unknown
  } = value
  return {
    ackOutputSourceRanges: record.ackOutputSourceRanges === 1,
    outputPause: record.outputPause === 1,
    outputPauseDropNotice: record.outputPause === 1 && record.outputPauseDropNotice === 1,
    inputAck: record.inputAck === 1,
    previewPhoneFit: record.previewPhoneFit === 1,
    outputCadence: record.outputCadence === 1
  }
}

export abstract class RemoteRuntimeTerminalResponseController extends RemoteRuntimeTerminalFlowController {
  private readonly eventStreamIds = new TerminalEventStreamIds()

  protected handleResponse(response: RuntimeRpcResponse<unknown>): void {
    if (!this.matchesCurrentEnvironmentRevision()) {
      this.closeForEnvironmentReplacement()
      return
    }
    let event: TerminalMultiplexEvent
    let channelEnd: ReturnType<typeof readChannelTerminalStreamEnd>
    try {
      const received = unwrapRuntimeRpcResult(response) as TerminalMultiplexEvent
      channelEnd = readChannelTerminalStreamEnd(received)
      event = channelEnd ?? received
    } catch (error) {
      // A relay answers a lost host this way; its own socket stays open.
      this.handleConnectionError(error instanceof Error ? error : new Error(String(error)))
      return
    }

    if (event.type === 'ready') {
      this.ready = true
      this.resolveReadyIfConnected()
      return
    }

    if (!('streamId' in event) || typeof event.streamId !== 'number') {
      return
    }
    let endedOnChannel = channelEnd !== null
    if ('closedChannel' in event && event.closedChannel === true) {
      endedOnChannel = true
      this.onSharedStreamCut?.(this.environmentId)
    }
    const stream = this.soleTerminal
      ? this.streams.values().next().value
      : channelEnd // no relay renumbers its nested id
        ? this.streams.get(channelEnd.streamId)
        : this.eventStreamIds.find(event, event.streamId, this.streams)
    if (!stream) {
      return
    }
    stream.watchdog.recordInbound(false)
    if (event.type === 'end' && shouldHoldE2eRemoteTerminalEnd(stream.terminal)) {
      return
    }
    if (event.type === 'subscribed') {
      const capabilities = parseSubscribedCapabilities(event.capabilities)
      if (
        capabilities.ackOutputSourceRanges &&
        typeof event.streamGeneration === 'string' &&
        event.streamGeneration.length > 0
      ) {
        stream.acknowledgeOutputSourceRanges = true
        stream.streamGeneration = event.streamGeneration
      }
      stream.supportsOutputPause = capabilities.outputPause
      stream.supportsPausedOutputDropNotice = capabilities.outputPauseDropNotice
      // Why require the ledger id: without it a runtime restart could not be told apart, and replay would run input twice.
      stream.inputLedgerId =
        capabilities.inputAck &&
        typeof event.inputLedgerId === 'string' &&
        event.inputLedgerId.length > 0
          ? event.inputLedgerId
          : null
      stream.supportsInputAck = stream.inputLedgerId !== null
      stream.supportsOutputCadence = capabilities.outputCadence
      this.syncOutputCadence(stream)
      if (capabilities.previewPhoneFit) {
        stream.callbacks.onPreviewPhoneFitCapability?.()
      }
      if (stream.supportsOutputPause) {
        stream.callbacks.onOutputPauseCapability?.()
      }
      if (!stream.initialSnapshotReceived) {
        stream.callbacks.onSubscribeAcknowledged?.(
          event.terminal === stream.terminal
            ? parseTerminalAttachmentLaunchResult(event.launchResult)
            : undefined
        )
      }
    } else if (event.type === 'end') {
      disposeRemoteTerminalStreamState(
        stream,
        translate('auto.runtime.remoteTerminal.streamEnded', 'Remote terminal stream ended.')
      )
      this.streams.delete(stream.streamId)
      if (stream.capacityRejected) {
        if (stream.callbacks.onTransportClose) {
          stream.callbacks.onTransportClose({ recoverable: true, retryWithBackoff: true })
        } else {
          stream.callbacks.onError?.(TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR)
        }
      } else {
        stream.callbacks.onEnd?.(parseTerminalStreamEndVerdict(event.verdict), endedOnChannel)
      }
      this.closeIfIdle()
    } else if (event.type === 'error') {
      const message =
        typeof event.message === 'string' ? event.message : 'Remote terminal stream failed.'
      if (message === TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR) {
        stream.capacityRejected = true
        return
      }
      clearSnapshot(stream)
      rejectPendingSnapshotRequest(stream, message)
      // Binary Error can drop under backpressure; reliable errors must dispatch/release resync, never disarm watchdog with gate still shut.
      if (stream.resyncPendingSend) {
        this.sendDeferredResyncSnapshot(stream)
      } else {
        clearResyncTimer(stream)
        stream.resyncInFlight = false
      }
      stream.callbacks.onError?.(message)
    } else if (event.type === 'fit-override-changed') {
      if (
        (event.mode !== 'mobile-fit' &&
          event.mode !== 'remote-desktop-fit' &&
          event.mode !== 'desktop-fit') ||
        typeof event.cols !== 'number' ||
        typeof event.rows !== 'number' ||
        // Restarted hosts can publish 0x0 before learning grid; rejecting that hold prevents a one-cell pane whose keys never reach shell.
        (event.mode !== 'desktop-fit' && (event.cols <= 0 || event.rows <= 0))
      ) {
        return
      }
      stream.callbacks.onFitOverrideChanged?.({
        mode: event.mode,
        cols: event.cols,
        rows: event.rows
      })
    } else if (event.type === 'driver-changed') {
      if (!isTerminalDriverState(event.driver)) {
        return
      }
      stream.callbacks.onDriverChanged?.(event.driver)
    }
  }
}
