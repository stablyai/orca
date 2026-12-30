import {
  TerminalStreamOpcode,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { TerminalOutputMeta } from '../../terminal/terminal-output-frame-chunks'
import { iterateStreamOutputFrames } from './terminal-stream-resume-ledger'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences,
  type TerminalReplyQueryScanState
} from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import { TERMINAL_MULTIPLEX_PENDING_MAX_BYTES } from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { measureTerminalStreamByteLength } from '../../terminal/terminal-stream-byte-length'
import { createTerminalOutputBatcher, type TerminalOutputBatcher } from './terminal-output-batcher'
import { trimPendingOutputToBudget } from './terminal-stream-replay'
import { allocateTerminalSubscriptionStreamId } from './terminal-subscription-stream-id'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'
import {
  publishTerminalSubscribeBinarySnapshot,
  pushLiveOutput
} from './terminal-subscribe-binary-snapshot'
import { sendTerminalCreditRecoverySnapshot } from './terminal-subscribe-recovery-snapshot'
import { activateTerminalSubscribeBinaryLive } from './terminal-subscribe-binary-live'
import { registerTerminalSubscribeBinaryControlFrames } from './terminal-subscribe-binary-control-frames'
import {
  createTerminalOutputCredit,
  TERMINAL_QUERY_REPLAY_MAX_CHARS,
  type TerminalOutputCredit
} from './terminal-output-credit'
import { registerTerminalStreamToken } from './terminal-stream-tokens'
export async function runTerminalBinarySubscription(args: TerminalSubscriptionArgs): Promise<void> {
  const { runtime, registration, sendBinary, ptyId, clientId, viewer, isMobile } = args
  if (!sendBinary) {
    throw new Error('binary_terminal_stream_required')
  }
  const streamId = allocateTerminalSubscriptionStreamId()
  const remoteDesktopSubscriptionKey = `stream:${streamId}`
  let cursor = 0
  let desktopClaimTail: Promise<boolean> = Promise.resolve(true)
  let pendingQueryScanState: TerminalReplyQueryScanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  let pendingQueryChars = 0
  let unsubscribeData = (): void => {}
  let unregisterBinaryHandler = (): void => {}
  let outputCredit: TerminalOutputCredit | null = null
  let streamToken: ReturnType<typeof registerTerminalStreamToken> | null = null
  let resolveStream = (): void => {}
  const streamClosed = new Promise<void>((resolve) => {
    resolveStream = resolve
  })
  const sendFrame = (
    opcode: TerminalStreamOpcode,
    payload: Uint8Array<ArrayBufferLike> = new Uint8Array(),
    frameSeq = cursor++
  ): void => {
    if (state.closed || !sendBinary) {
      return
    }
    streamToken?.ledger?.noteSentFrame(opcode)
    sendBinary(encodeTerminalStreamFrame({ opcode, streamId, seq: frameSeq, payload }), {
      compressible: true
    })
  }
  const sendOutputFrames = (data: string, meta?: TerminalOutputMeta): void => {
    // Why text: phones before this release can't decode OutputSpan, so a span here is output they drop.
    for (const chunk of iterateStreamOutputFrames(streamToken?.ledger, data, meta)) {
      sendFrame(chunk.opcode ?? TerminalStreamOpcode.Output, chunk.bytes, chunk.seq)
    }
  }
  const outputBatcher: TerminalOutputBatcher = createTerminalOutputBatcher((data, meta) => {
    // Metadata bypasses credit so dropped output never loses a cwd change.
    if (meta?.cwd !== undefined) {
      sendFrame(
        TerminalStreamOpcode.Metadata,
        encodeTerminalStreamJson({ cwd: meta.cwd }),
        meta.seq
      )
    }
    if (outputCredit) {
      outputCredit.deliver(data, meta)
    } else {
      sendOutputFrames(data, meta)
    }
  })
  const { output } = runtime.parts
  const receivedSeq = (): number => output.outputSequences.of(ptyId)
  const reader = { settledSeq: receivedSeq() }
  const state: TerminalSubscribeBinaryState = {
    streamId,
    remoteDesktopSubscriptionKey,
    closed: false,
    buffering: true,
    pendingRemoteDesktopViewport: null,
    lastResizeCols: undefined,
    resizeGeneration: 0,
    pendingOutput: [],
    pendingOutputBytes: 0,
    pendingOutputOverflowed: false,
    unreadOutput: { reader, ...output.retainUnreadOutput(ptyId, reader) },
    receivedSeq,
    pendingQuerySequences: [],
    pendingQueryOverflowed: false,
    lateRendererReadyPromise: null,
    abortRendererMountWait: () => {},
    outputBatcher,
    unsubscribeResize: () => {},
    unsubscribeFit: () => {},
    registeredRemoteDesktopDriver: false,
    displayMode: 'auto',
    streamClosed,
    sendFrame
  }
  registration.setTeardown((release) => {
    outputCredit?.close(release)
    state.outputBatcher.flush()
    outputCredit?.dispose()
    state.outputBatcher.dispose()
    streamToken?.release()
    state.closed = true
    state.unreadOutput.release()
    unsubscribeData()
    state.unsubscribeResize()
    state.unsubscribeFit()
    unregisterBinaryHandler()
    state.abortRendererMountWait()
    // Registration owns phone presence; only desktop viewers take width floors here.
    if (!isMobile && state.registeredRemoteDesktopDriver && clientId) {
      runtime.parts.views.unregisterRemoteDesktopViewer(ptyId, remoteDesktopSubscriptionKey)
    }
    resolveStream()
  })
  if (registration.released) {
    return
  }
  // Only clients that ask get credit; others, and hosts before it, stream uncredited.
  if (args.params.capabilities?.outputAck === 1) {
    outputCredit = createTerminalOutputCredit({
      send: sendOutputFrames,
      sendRecoverySnapshot: () => sendTerminalCreditRecoverySnapshot(args, state)
    })
    streamToken = registerTerminalStreamToken(args, outputCredit.acknowledge)
  }
  unregisterBinaryHandler = registerTerminalSubscribeBinaryControlFrames(
    args,
    streamId,
    remoteDesktopSubscriptionKey,
    {
      isClosed: () => state.closed,
      isBuffering: () => state.buffering,
      setRegisteredRemoteDesktopDriver: () => {
        state.registeredRemoteDesktopDriver = true
      },
      setPendingRemoteDesktopViewport: (viewport) => {
        state.pendingRemoteDesktopViewport = viewport
      },
      getDesktopClaimTail: () => desktopClaimTail,
      setDesktopClaimTail: (tail) => {
        desktopClaimTail = tail
      },
      sendFrame
    }
  )
  const unsubscribeStreamData = output.subscribeToTerminalData(ptyId, (data, meta) => {
    if (state.closed) {
      return
    }
    if (state.buffering || state.firstImage) {
      if (state.pendingQuerySequences.length === 0) {
        pendingQueryChars = 0
      }
      const rawLength = meta?.rawLength
      if (
        typeof meta?.seq === 'number' &&
        typeof rawLength === 'number' &&
        rawLength === data.length
      ) {
        const scan = scanTerminalReplyQuerySequences(
          data,
          meta.seq - rawLength,
          pendingQueryScanState,
          { ascii: false, anyReport: true }
        )
        pendingQueryScanState = scan.state
        for (const query of scan.queries) {
          if (pendingQueryChars + query.data.length > TERMINAL_QUERY_REPLAY_MAX_CHARS) {
            state.pendingQueryOverflowed = true
            break
          }
          state.pendingQuerySequences.push(query)
          pendingQueryChars += query.data.length
        }
      } else {
        pendingQueryScanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
      }
    }
    if (state.buffering) {
      const remainingBudget = Math.max(
        1,
        TERMINAL_MULTIPLEX_PENDING_MAX_BYTES - state.pendingOutputBytes
      )
      const measurement = measureTerminalStreamByteLength(data, {
        stopAfterBytes: remainingBudget
      })
      state.pendingOutput.push({ data, bytes: measurement.byteLength, meta })
      state.pendingOutputBytes += measurement.byteLength
      const trimmed = trimPendingOutputToBudget(state.pendingOutput, state.pendingOutputBytes)
      state.pendingOutputBytes = trimmed.bytes
      state.pendingOutputOverflowed ||= trimmed.overflowed
      return
    }
    pushLiveOutput(state, output.outputSequences.numberingOf(ptyId), { data, bytes: 0, meta })
  })
  // Capture live bytes before fit awaits; early presence would suppress main before any view could answer queries.
  const releaseViewSubscriber = runtime.parts.views.registerRemoteTerminalViewSubscriber(
    ptyId,
    undefined,
    isMobile ? clientId : undefined,
    false,
    viewer
  )
  unsubscribeData = () => {
    releaseViewSubscriber()
    unsubscribeStreamData()
  }
  await publishTerminalSubscribeBinarySnapshot(args, state, streamToken)
  if (registration.released) {
    return
  }
  args.onEstablished?.()
  activateTerminalSubscribeBinaryLive(args, state, outputCredit)
  await streamClosed
}
