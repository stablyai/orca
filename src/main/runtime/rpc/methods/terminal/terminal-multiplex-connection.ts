import type { RemoteTerminalViewer } from '../../../terminal/view/remote-terminal-viewers'
import type { z } from 'zod'
import type { RpcContext } from '../../core'
import type {
  TerminalInputAckKind,
  TerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import type {
  TerminalMultiplexSnapshotRequestFrame,
  TerminalMultiplexSubscribeFrame
} from './stream-schemas'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import type { MultiplexPtyWaitAdmission } from './terminal-multiplex-pty-wait-admission'
import type { TerminalMultiplexLinkEstimate } from './terminal-multiplex-link-estimate'
import type { TerminalStreamEndVerdict } from '../../../../../shared/terminal/stream/terminal-stream-end-verdict'

export type MultiplexSubscribeRequest = z.infer<typeof TerminalMultiplexSubscribeFrame>
export type MultiplexSnapshotRequest = z.infer<typeof TerminalMultiplexSnapshotRequestFrame>
export type MultiplexEmit = (result: unknown) => void

export type TerminalMultiplexConnectionBase = {
  runtime: RpcContext['runtime']
  connectionId: string
  pairedDeviceId: RpcContext['pairedDeviceId']
  getDesktopBridgeRequesterPeerKey?: () => string | undefined
  // The authenticated device, whose departure ends this connection's views.
  viewer: RemoteTerminalViewer
  sendBinary: NonNullable<RpcContext['sendBinary']>
  registerBinaryStreamHandler: NonNullable<RpcContext['registerBinaryStreamHandler']>
  signal: RpcContext['signal']
  emit: MultiplexEmit
  closed: boolean
  cursor: number
  streams: Map<number, TerminalMultiplexStream>
  pendingPtyWaitControllers: Map<number, Set<AbortController>>
  ptyWaitAdmission: MultiplexPtyWaitAdmission
  ackTotalInFlightBytes: number
  // While pacing: bytes from every stream still ahead of the last recovery image; the next waits for zero.
  ackRecoveryFenceBytes: number
  ackRecoverySnapshotsInFlight: number
  ackTotalWindowBytes: number
  linkEstimate: TerminalMultiplexLinkEstimate
  // Sum of streams' held bytes above the legacy pending cap, bounded by the connection window legacy would have used.
  ackTotalHoldbackBytes: number
  // The pane whose next chunk is waiting for room, and what echoes have sent past it.
  ackPacedTurn: TerminalMultiplexStream | null
  ackPacedTurnPassedBytes: number
  ackFlushCursorStreamId: number | null
  resolveMultiplex: () => void
  multiplexClosed: Promise<void>
  unregisterControlHandler: () => void
}

export type TerminalMultiplexFrameDelivery = {
  sendFrame: (
    streamId: number,
    opcode: TerminalStreamOpcode,
    payload?: Uint8Array<ArrayBufferLike>,
    frameSeq?: number
  ) => boolean
  sendStreamError: (streamId: number, message: string) => void
  notifyStreamWriteUnavailable: (
    stream: TerminalMultiplexStream,
    outcome: 'delivered' | 'rejected' | 'failed'
  ) => void
  /** Cumulative ack of sequenced input through `appliedSeq`; `resend` also asks for everything after it. */
  sendInputAck: (
    stream: TerminalMultiplexStream,
    appliedSeq: number,
    kind: TerminalInputAckKind
  ) => void
  sendResizedFrame: (
    stream: TerminalMultiplexStream,
    event: { cols: number; rows: number; displayMode: string; reason: string; seq?: number }
  ) => void
  canSendAckGatedOutput: (stream: TerminalMultiplexStream, bytes: number) => boolean
  sendAckGatedOutput: (
    stream: TerminalMultiplexStream,
    chunk: TerminalOutputFrameChunk,
    fromBacklog?: boolean
  ) => boolean
  queueOrSendOutput: (stream: TerminalMultiplexStream, chunk: TerminalOutputFrameChunk) => void
}

export type TerminalMultiplexFlowControl = {
  sendAckRecoverySnapshot: (stream: TerminalMultiplexStream) => Promise<void>
  flushAckPendingOutput: (stream: TerminalMultiplexStream, maxChunks?: number) => number
  flushAllAckPendingOutput: () => void
  acknowledgeOutput: (stream: TerminalMultiplexStream, bytes: number) => void
}

export type TerminalMultiplexCleanup = {
  detachStream: (
    streamId: number,
    endVerdict: TerminalStreamEndVerdict | null,
    releaseRemoteDesktopDriver?: boolean
  ) => void
  cancelPendingPtyWaits: (streamId: number) => void
  cancelAllPendingPtyWaits: () => void
  closeMultiplex: () => void
}

export type TerminalMultiplexSlotFrames = {
  handleSlotFrame: (stream: TerminalMultiplexStream, frame: TerminalStreamFrame) => void
  sendRequestedSnapshot: (
    stream: TerminalMultiplexStream,
    request: MultiplexSnapshotRequest
  ) => Promise<void>
}

export type TerminalMultiplexSubscribeFrame = {
  handleSubscribeFrame: (payload: Uint8Array<ArrayBufferLike>) => Promise<void>
}

export type TerminalMultiplexConnection = TerminalMultiplexConnectionBase &
  TerminalMultiplexFrameDelivery &
  TerminalMultiplexFlowControl &
  TerminalMultiplexCleanup &
  TerminalMultiplexSlotFrames &
  TerminalMultiplexSubscribeFrame

export function isMultiplexStreamAttached(
  state: Pick<TerminalMultiplexConnection, 'closed' | 'streams'>,
  stream: TerminalMultiplexStream
): boolean {
  return !state.closed && state.streams.get(stream.streamId) === stream
}
