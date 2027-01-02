import { isOlderWindowTerminalStreamEnd } from '#shared/terminal/stream/terminal-stream-end-verdict'
import { RELEASE_SYNCHRONIZED_OUTPUT } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText,
  type TerminalStreamFrame
} from '#shared/terminal/stream/terminal-stream-protocol'
import { TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR } from '#shared/terminal/stream/terminal-multiplex-flow-control'
import { recordE2eRemoteTerminalInitialSnapshotTruncated } from '../streams/diagnostics/remote-runtime-terminal-e2e-control'
import { RemoteRuntimeTerminalResponseController } from '../streams/frames/remote-runtime-terminal-response-controller'
import {
  MAX_REMOTE_TERMINAL_SNAPSHOT_BYTES,
  REMOTE_TERMINAL_SNAPSHOT_TOO_LARGE
} from './remote-terminal-snapshot-policy'
import { classifySnapshotAvailability } from './remote-terminal-snapshot-outcome'
import {
  clearPendingSnapshotRequest,
  clearResyncTimer,
  clearSnapshot,
  rejectPendingSnapshotRequest
} from './remote-terminal-snapshot-lifecycle'
import { concatBytes, decodeSnapshotInfo } from './remote-terminal-snapshot-decode'
import type { RemoteRuntimeMultiplexedTerminalCallbacks } from '../streams/remote-terminal-stream-contracts'
import type { RemoteRuntimeMultiplexedTerminalState } from '../streams/remote-terminal-stream-state'
import type {
  RemoteRuntimeSnapshotInfo,
  RemoteRuntimeSnapshotRequest
} from './remote-terminal-snapshot-contracts'

type PushedSnapshotMeta = NonNullable<
  Parameters<RemoteRuntimeMultiplexedTerminalCallbacks['onSnapshot']>[1]
>

export abstract class RemoteRuntimeTerminalBinarySnapshots extends RemoteRuntimeTerminalResponseController {
  protected handleSnapshotOrErrorFrame(
    frame: TerminalStreamFrame,
    stream: RemoteRuntimeMultiplexedTerminalState
  ): void {
    if (frame.opcode === TerminalStreamOpcode.SnapshotStart) {
      this.startSnapshot(frame.payload, stream)
    } else if (frame.opcode === TerminalStreamOpcode.SnapshotChunk) {
      this.collectSnapshotChunk(frame.payload, stream)
    } else if (frame.opcode === TerminalStreamOpcode.SnapshotEnd) {
      this.finishSnapshot(stream)
    } else if (frame.opcode === TerminalStreamOpcode.Error) {
      this.handleStreamError(decodeTerminalStreamText(frame.payload), stream)
    }
  }

  private startSnapshot(
    payload: TerminalStreamFrame['payload'],
    stream: RemoteRuntimeMultiplexedTerminalState
  ): void {
    clearSnapshot(stream)
    stream.snapshotInfo = decodeSnapshotInfo(payload)
    stream.snapshotTarget = snapshotTargetOf(stream, stream.snapshotInfo)
    if (stream.snapshotTarget === 'recovery') {
      this.noteResyncSnapshotProgress(stream)
    }
  }

  private collectSnapshotChunk(
    payload: TerminalStreamFrame['payload'],
    stream: RemoteRuntimeMultiplexedTerminalState
  ): void {
    if (stream.snapshotOverflowed) {
      return
    }
    stream.snapshotBytes += payload.byteLength
    if (stream.snapshotBytes > MAX_REMOTE_TERMINAL_SNAPSHOT_BYTES) {
      stream.snapshotOverflowed = true
      if (stream.snapshotTarget === 'initial') {
        stream.callbacks.onError?.(REMOTE_TERMINAL_SNAPSHOT_TOO_LARGE)
      }
      return
    }
    stream.snapshotChunks.push(payload)
    if (stream.snapshotTarget === 'recovery') {
      this.noteResyncSnapshotProgress(stream)
    }
  }

  private finishSnapshot(stream: RemoteRuntimeMultiplexedTerminalState): void {
    const { snapshotInfo: info, snapshotTarget: target } = stream
    const data = stream.snapshotOverflowed
      ? ''
      : decodeTerminalStreamText(concatBytes(stream.snapshotChunks))
    if (target === 'initial' && info?.truncated === true) {
      recordE2eRemoteTerminalInitialSnapshotTruncated()
    }
    const isUsable = isSnapshotUsable(stream)
    const request = answeredSnapshotRequest(stream)
    if (request) {
      answerSnapshotRequest(stream, request, isUsable ? data : null)
    } else if (isUsable && target === 'initial') {
      stream.callbacks.onSnapshot(data, pushedSnapshotMeta(info))
    } else if (isUsable && target === 'recovery') {
      if (info !== null) {
        stream.callbacks.onOutputGapRecovered?.()
      }
      // Pushed recovery replaces screen/scrollback, including empty images, because dropped output leaves an unsafe splice gap. RELEASE_SYNCHRONIZED_OUTPUT clears mode 2026: erase-screen alone leaves its latch blocking paint.
      stream.callbacks.onSnapshot(
        `${RELEASE_SYNCHRONIZED_OUTPUT}\x1b[2J\x1b[3J\x1b[H${data}`,
        pushedSnapshotMeta(info)
      )
    }
    clearSnapshot(stream)

    if (target === 'initial') {
      restartOutputAt(stream, info?.seq)
      stream.initialSnapshotReceived = true
      stream.callbacks.onSubscribed?.()
    } else if (target === 'request') {
      this.sendDeferredResyncSnapshot(stream)
    } else if (isUsable) {
      restartOutputAt(stream, info?.seq)
      stream.recoverySnapshotSeq = info?.seq
      stream.pausedOutputGapExpected = false
      stream.resyncAttempts = 0
    } else if (stream.resyncInFlight) {
      // Only applied recovery advances authority; discarded images must leave the prior gap detectable.
      this.scheduleResyncRetry(stream)
    } else {
      // Discarded pushed recovery leaves output missing; pull now instead of waiting for another chunk to expose it.
      this.requestResyncSnapshot(stream)
    }
  }

  private handleStreamError(message: string, stream: RemoteRuntimeMultiplexedTerminalState): void {
    if (isOlderWindowTerminalStreamEnd(message)) {
      return
    }
    if (message === TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR) {
      stream.capacityRejected = true
      return
    }
    clearSnapshot(stream)
    if (stream.pendingSnapshotRequest) {
      rejectPendingSnapshotRequest(stream, message)
      this.sendDeferredResyncSnapshot(stream)
      return
    }
    // Why: a failed resync must re-open the live path or output stalls forever.
    clearResyncTimer(stream)
    stream.resyncInFlight = false
    stream.resyncPendingSend = false
    stream.callbacks.onError?.(message)
  }
}

function snapshotTargetOf(
  stream: RemoteRuntimeMultiplexedTerminalState,
  info: RemoteRuntimeSnapshotInfo | null
): RemoteRuntimeMultiplexedTerminalState['snapshotTarget'] {
  if (typeof info?.requestId === 'number') {
    return 'request'
  }
  if (!stream.initialSnapshotReceived) {
    return 'initial'
  }
  // An image the host pushed after dropping output never answers our request.
  return stream.pendingSnapshotRequest && !info?.pushedAfterOverflow ? 'request' : 'recovery'
}

function isSnapshotUsable(stream: RemoteRuntimeMultiplexedTerminalState): boolean {
  const { snapshotInfo: info, snapshotOverflowed, snapshotTarget } = stream
  // Why: a recovery the host marks unavailable carries '' that is not the buffer; applying it erases the pane.
  if (snapshotTarget === 'recovery') {
    return classifySnapshotAvailability(snapshotOverflowed, info).kind === 'snapshot'
  }
  // Initial truncation drops retained history, but the latest-screen image remains authoritative.
  return !snapshotOverflowed && (snapshotTarget === 'initial' || info?.truncated !== true)
}

function answeredSnapshotRequest(
  stream: RemoteRuntimeMultiplexedTerminalState
): RemoteRuntimeSnapshotRequest | null {
  const { pendingSnapshotRequest: request, snapshotInfo: info } = stream
  if (stream.snapshotTarget !== 'request' || !request) {
    return null
  }
  const answers =
    typeof info?.requestId === 'number'
      ? info.requestId === request.requestId
      : stream.initialSnapshotReceived
  return answers ? request : null
}

/** `data` is null when the host's answer holds no usable image. */
function answerSnapshotRequest(
  stream: RemoteRuntimeMultiplexedTerminalState,
  request: RemoteRuntimeSnapshotRequest,
  data: string | null
): void {
  const info = stream.snapshotInfo
  const availability = classifySnapshotAvailability(stream.snapshotOverflowed, info)
  if (
    data !== null &&
    request.repaintsPane &&
    availability.kind === 'snapshot' &&
    typeof info?.seq === 'number'
  ) {
    // Why: the repaint covers the announced pause gap; a later loss must still resync.
    stream.pausedOutputGapExpected = false
    if (typeof stream.expectedSeq === 'number' && info.seq > stream.expectedSeq) {
      // Applied reveal image covers paused output through info.seq; stale baseline falsely resyncs and clears it (#22087).
      stream.expectedSeq = info.seq
    }
  }
  request.resolve({
    availability,
    snapshot:
      data === null
        ? null
        : {
            data,
            cols: info?.cols ?? 80,
            rows: info?.rows ?? 24,
            seq: info?.seq,
            source: info?.source,
            kittyKeyboardFlags: info?.kittyKeyboardFlags,
            alternateScreen: info?.alternateScreen,
            terminalOwner: info?.terminalOwner,
            lastTitle: info?.lastTitle,
            pendingEscapeTailAnsi: info?.pendingEscapeTailAnsi,
            // The host folds the normal buffer into `data` (see terminal-snapshot-publication.ts).
            carriesNormalBuffer: true
          }
  })
  clearPendingSnapshotRequest(stream)
}

function pushedSnapshotMeta(info: RemoteRuntimeSnapshotInfo | null): PushedSnapshotMeta {
  return {
    pendingEscapeTailAnsi: info?.pendingEscapeTailAnsi,
    seq: info?.seq,
    kittyKeyboardFlags: info?.kittyKeyboardFlags,
    alternateScreen: info?.alternateScreen,
    terminalOwner: info?.terminalOwner,
    lastTitle: info?.lastTitle,
    mode2031Subscribed: info?.mode2031Subscribed,
    // Replay at host grid dimensions because wraps/cursor moves depend on it; pushes must carry the same dimensions as requests.
    cols: info?.cols,
    rows: info?.rows,
    // Absent counts as none: older hosts push desktop images screen-only.
    carriesHistory: (info?.scrollbackRows ?? 0) > 0
  }
}

/** Live output continues from the image just applied, so nothing before it is missing any more. */
function restartOutputAt(
  stream: RemoteRuntimeMultiplexedTerminalState,
  seq: number | undefined
): void {
  clearResyncTimer(stream)
  stream.expectedSeq = seq
  stream.commandProbeBaselineSeq = undefined
  stream.resyncInFlight = false
  stream.resyncPendingSend = false
}
