import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE
} from '../../../../../shared/terminal/output/terminal-covered-output-signals'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamJson,
  type TerminalStreamFrame
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  TerminalMultiplexLegacyAckFrame,
  TerminalMultiplexSnapshotRequestFrame
} from './stream-schemas'
import { getTerminalInputSequenceLedger } from './terminal-input-sequence-ledger'
import { handleMultiplexInputFrame } from './terminal-multiplex-input-frame'
import {
  getOutputAfterSnapshotSeq,
  normalizeMultiplexSnapshotScrollbackRows
} from './terminal-stream-replay'
import {
  sendSnapshotFrames,
  serializeBudgetedRequestedSnapshot
} from './terminal-snapshot-publication'
import { chainPassiveDesktopResize, updateViewportForClient } from './terminal-viewport-update'
import { notePausedOutputDropped } from './terminal-multiplex-paused-output-drop'
import { releaseAckPendingHoldbackIfDrained } from './terminal-multiplex-ack-window'
import {
  dropQueuedOutputShownBySnapshot,
  isHalfEndedString,
  noteSentImage,
  receivedEscapeTail,
  requestedImageEscapeTail,
  takeImageNotBehind
} from './terminal-multiplex-recovery-image'
import {
  answerUndeliveredYieldedQueries,
  discardPendingMultiplexOutput,
  escapeTailFrame,
  replayQueriesDroppedBehindRequestedSnapshot,
  replaySnapshotCoveredQueries
} from './terminal-multiplex-yielded-queries'
import {
  isMultiplexStreamAttached,
  type MultiplexSnapshotRequest,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import type { TerminalMultiplexStream, TerminalViewportClient } from './terminal-stream-types'

function decodeViewportFrame(
  payload: TerminalStreamFrame['payload']
): { cols: number; rows: number } | null {
  const viewport = decodeTerminalStreamJson<{ cols?: unknown; rows?: unknown }>(payload)
  return viewport && typeof viewport.cols === 'number' && typeof viewport.rows === 'number'
    ? { cols: viewport.cols, rows: viewport.rows }
    : null
}

export function installMultiplexSlotFrames(state: TerminalMultiplexConnection): void {
  const { runtime } = state
  const inputSequenceLedger = getTerminalInputSequenceLedger(runtime)
  const isLive = (stream: TerminalMultiplexStream): boolean =>
    isMultiplexStreamAttached(state, stream) && !stream.exitDrainTimer
  const applyStreamViewport = (
    stream: TerminalMultiplexStream,
    client: TerminalViewportClient,
    viewport: { cols: number; rows: number }
  ) =>
    updateViewportForClient(
      runtime,
      stream.ptyId,
      stream.remoteDesktopSubscriptionKey,
      client,
      viewport,
      stream.isMobile ? 'mobile' : 'desktop',
      'register',
      !stream.supportsDesktopViewportClaims
    )
  state.handleSlotFrame = (stream: TerminalMultiplexStream, frame: TerminalStreamFrame): void => {
    if (!isMultiplexStreamAttached(state, stream)) {
      return
    }
    if (frame.opcode === TerminalStreamOpcode.Unsubscribe) {
      state.cancelPendingPtyWaits(stream.streamId)
      state.detachStream(stream.streamId, null)
      return
    }
    if (frame.opcode === TerminalStreamOpcode.Ack) {
      const payload = decodeTerminalStreamJson<unknown>(frame.payload) ?? {}
      const parsed = TerminalMultiplexLegacyAckFrame.safeParse(payload)
      if (parsed.success) {
        state.acknowledgeOutput(stream, parsed.data.bytes)
      }
      return
    }
    if (stream.exitDrainTimer) {
      return
    }
    if (frame.opcode === TerminalStreamOpcode.Input) {
      handleMultiplexInputFrame(state, inputSequenceLedger, stream, frame)
      return
    }
    if (frame.opcode === TerminalStreamOpcode.SetOutputPaused && stream.supportsOutputPause) {
      const payload = decodeTerminalStreamJson<{ paused?: unknown }>(frame.payload)
      if (typeof payload?.paused !== 'boolean' || stream.outputPaused === payload.paused) {
        return
      }
      if (payload.paused) {
        // Why: main yielded these batched bytes' query replies to this view at ingestion, so deliver them rather than drop them.
        stream.outputBatcher.flush()
      }
      stream.outputPaused = payload.paused
      if (stream.outputPaused) {
        stream.canDrainSnapshotOutput = false
        stream.pausedOutputDropNoticeSent = false
        const discardsQueuedOutput =
          stream.ackPendingOutput.length > 0 || stream.ackPendingOutputOverflowed
        stream.ackPendingOutput = []
        stream.ackPendingOutputBytes = 0
        stream.ackPendingOutputOverflowed = false
        // Resumed output starts a new backlog; a stale label would seed slow rate samples.
        stream.ackOutputWaited = false
        releaseAckPendingHoldbackIfDrained(state, stream)
        answerUndeliveredYieldedQueries(runtime, stream)
        if (discardsQueuedOutput) {
          notePausedOutputDropped(state, stream)
        }
      }
      return
    }
    if (frame.opcode === TerminalStreamOpcode.SetOutputCadence && stream.supportsOutputCadence) {
      const payload = decodeTerminalStreamJson<{ cadence?: unknown }>(frame.payload)
      if (payload?.cadence === 'focused' || payload?.cadence === 'background') {
        stream.outputBatcher.setCadence(payload.cadence)
      }
      return
    }
    if (frame.opcode === TerminalStreamOpcode.Resize && stream.client) {
      const viewport = decodeViewportFrame(frame.payload)
      if (!viewport) {
        return
      }
      // Register stream geometry for detach cleanup; older clients cannot claim explicitly.
      if (!stream.isMobile && stream.client?.id) {
        stream.registeredRemoteDesktopDriver = true
        if (stream.buffering) {
          stream.pendingRemoteDesktopViewport = viewport
          return
        }
      }
      stream.desktopClaimTail = chainPassiveDesktopResize(
        stream.desktopClaimTail,
        stream.supportsDesktopViewportClaims,
        () =>
          isLive(stream)
            ? applyStreamViewport(stream, stream.client!, viewport)
            : Promise.resolve({ applied: false })
      )
      return
    }
    if (frame.opcode === TerminalStreamOpcode.ClaimViewport && stream.client && !stream.isMobile) {
      const viewport = decodeViewportFrame(frame.payload)
      if (!viewport) {
        return
      }
      stream.registeredRemoteDesktopDriver = true
      const claim = () => {
        if (!isLive(stream)) {
          return false
        }
        return runtime.parts.views.updateRemoteDesktopViewer(
          stream.ptyId,
          stream.remoteDesktopSubscriptionKey,
          stream.client!.id,
          viewport.cols,
          viewport.rows,
          true
        )
      }
      stream.desktopClaimTail = stream.desktopClaimTail.then(claim, claim).catch(() => false)
      return
    }
    if (frame.opcode === TerminalStreamOpcode.SnapshotRequest) {
      const payload = TerminalMultiplexSnapshotRequestFrame.safeParse(
        decodeTerminalStreamJson<unknown>(frame.payload) ?? {}
      )
      void state.sendRequestedSnapshot(stream, payload.success ? payload.data : {})
    }
  }
  state.sendRequestedSnapshot = async (
    stream: TerminalMultiplexStream,
    request: MultiplexSnapshotRequest
  ): Promise<void> => {
    if (!isLive(stream)) {
      return
    }
    stream.outputBatcher.flush()
    stream.canDrainSnapshotOutput = !stream.buffering && !stream.outputPaused
    stream.pendingOutputOverflowed = false
    stream.buffering = true
    const requestId = request.requestId
    let sentSnapshotOutputSeq: number | undefined
    let sentSnapshotEscapeTail: string | undefined
    const { outputSequences } = runtime.parts.output
    const numbering = outputSequences.numberingOf(stream.ptyId)
    const readPosition = () => ({
      image: stream.recoveryImage,
      seq: outputSequences.of(stream.ptyId),
      escapeTail: receivedEscapeTail(state, stream)
    })
    let beforeBuffer = readPosition()
    try {
      const scrollbackRows = normalizeMultiplexSnapshotScrollbackRows(request.scrollbackRows)
      const takeImage = () =>
        serializeBudgetedRequestedSnapshot(runtime.parts.screens, stream.ptyId, scrollbackRows)
      let serialized = await takeImageNotBehind(takeImage, () => stream.recoveryImage, numbering)
      if (!isLive(stream)) {
        return
      }
      let size = runtime.parts.ptyHost.getTerminalSize(stream.ptyId)
      let displayMode = runtime.parts.views.getMobileDisplayMode(stream.ptyId)
      if (stream.pendingOutputOverflowed) {
        // Overflow tail is newer than the initial snapshot; request a current image rather than return null.
        stream.canDrainSnapshotOutput = false
        discardPendingMultiplexOutput(stream)
        beforeBuffer = readPosition()
        serialized = await takeImageNotBehind(takeImage, () => stream.recoveryImage, numbering)
        if (!isLive(stream)) {
          return
        }
        size = runtime.parts.ptyHost.getTerminalSize(stream.ptyId)
        displayMode = runtime.parts.views.getMobileDisplayMode(stream.ptyId)
        if (stream.pendingOutputOverflowed) {
          sendSnapshotFrames(
            (opcode, payload) => state.sendFrame(stream.streamId, opcode, payload),
            {
              kind: 'scrollback',
              cols: size?.cols ?? 80,
              rows: size?.rows ?? 24,
              requestId,
              displayMode,
              truncated: true,
              truncatedByByteBudget: false,
              unavailable: 'pending-output-overflowed',
              data: ''
            }
          )
          return
        }
      }
      sentSnapshotOutputSeq = serialized?.seq
      sentSnapshotEscapeTail = serialized?.pendingEscapeTailAnsi
      if (
        typeof requestId === 'number' &&
        sentSnapshotOutputSeq !== undefined &&
        stream.readsCoveredOutput
      ) {
        stream.answeredImage = { seq: sentSnapshotOutputSeq, numbering }
      }
      sendSnapshotFrames((opcode, payload) => state.sendFrame(stream.streamId, opcode, payload), {
        kind: 'scrollback',
        cols: serialized?.cols ?? size?.cols ?? 80,
        rows: serialized?.rows ?? size?.rows ?? 24,
        requestId,
        displayMode,
        seq: serialized?.seq,
        cwd: serialized?.cwd,
        source: serialized?.source,
        kittyKeyboardFlags: serialized?.kittyKeyboardFlags,
        alternateScreen: serialized?.alternateScreen,
        terminalOwner: serialized?.terminalOwner,
        lastTitle: serialized?.lastTitle,
        oscLinks: serialized?.oscLinks,
        pendingEscapeTailAnsi: requestedImageEscapeTail(stream, serialized),
        truncated: false,
        truncatedByByteBudget: serialized?.truncatedByByteBudget,
        scrollbackRows: serialized?.scrollbackRows,
        // No serializer answer does not prove emptiness; never publish an invented empty buffer.
        unavailable: serialized ? undefined : 'no-serializable-buffer',
        data: serialized?.data ?? ''
      })
    } catch (error) {
      if (!isLive(stream)) {
        return
      }
      state.sendStreamError(
        stream.streamId,
        error instanceof Error ? error.message : 'Remote terminal snapshot failed.'
      )
    } finally {
      if (isLive(stream)) {
        const shouldFlushPendingOutput = !stream.pendingOutputOverflowed
        stream.canDrainSnapshotOutput = false
        stream.buffering = false
        if (!shouldFlushPendingOutput) {
          discardPendingMultiplexOutput(stream)
        }
        const pendingOutput = stream.pendingOutput.splice(0)
        if (shouldFlushPendingOutput) {
          if (typeof requestId !== 'number') {
            if (typeof sentSnapshotOutputSeq === 'number') {
              noteSentImage(state, stream, {
                seq: sentSnapshotOutputSeq,
                pendingEscapeTailAnsi: sentSnapshotEscapeTail,
                numbering
              })
              if (stream.readsCoveredOutput) {
                sentSnapshotEscapeTail = dropQueuedOutputShownBySnapshot(
                  state,
                  stream,
                  sentSnapshotOutputSeq
                )
              }
              stream.droppedThroughSeq = 0
            }
            replaySnapshotCoveredQueries(
              state,
              stream,
              pendingOutput,
              sentSnapshotOutputSeq,
              sentSnapshotEscapeTail
            )
          } else {
            const image = stream.recoveryImage
            if (
              image?.isFirst &&
              image.numbering === numbering &&
              (sentSnapshotOutputSeq ?? Infinity) < image.seq
            ) {
              // The viewer now shows an older image, so it needs the output between the two.
              stream.recoveryImage = null
              const { seq, escapeTail } = beforeBuffer
              stream.outputBeforeQueue = {
                seq,
                // The frame below completes such a string.
                escapeTail: isHalfEndedString(escapeTail) ? '\x1b' : escapeTail
              }
              if (escapeTail) {
                state.queueOrSendOutput(stream, escapeTailFrame(stream, escapeTail, LEAVE_SEQUENCE))
              }
            } else if (image && image !== beforeBuffer.image && pendingOutput.length > 0) {
              // It was pushed meanwhile, and the output it reads next is the output that waited here.
              image.signals = new CoveredOutputSignals(beforeBuffer.escapeTail)
            }
            replayQueriesDroppedBehindRequestedSnapshot(state, stream, sentSnapshotEscapeTail)
          }
          for (const chunk of pendingOutput) {
            // Untagged snapshots reset live high-water, so suppress covered bytes; tagged side-consumer snapshots still owe live every chunk.
            const uncovered =
              typeof requestId === 'number'
                ? chunk
                : getOutputAfterSnapshotSeq(chunk, sentSnapshotOutputSeq)
            if (uncovered) {
              stream.outputBatcher.push(uncovered.data, uncovered.meta)
            }
          }
        }
        stream.pendingOutputBytes = 0
        stream.pendingOutputOverflowed = false
        if (!shouldFlushPendingOutput) {
          // The program may never print again, so nothing later would reveal the dropped end.
          if (stream.outputPaused) {
            notePausedOutputDropped(state, stream)
          } else {
            stream.ackPendingOutputOverflowed = true
            stream.ackRecoveryImageOutdated = true
            state.flushAckPendingOutput(stream)
          }
        }
        stream.outputBatcher.flush()
        // Apply resize parked during buffering now or it waits until the viewer resizes again.
        if (
          !stream.isMobile &&
          stream.client?.id &&
          stream.registeredRemoteDesktopDriver &&
          stream.pendingRemoteDesktopViewport
        ) {
          const viewport = stream.pendingRemoteDesktopViewport
          stream.pendingRemoteDesktopViewport = null
          void applyStreamViewport(stream, stream.client, viewport).catch(() => {})
        }
      }
    }
  }
}
