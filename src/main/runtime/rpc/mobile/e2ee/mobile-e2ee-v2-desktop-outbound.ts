import type { WebSocket } from 'ws'
import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue,
  type WsOutboundOverflowEvidence
} from '../../../../../shared/network/websocket/ws-outbound-backpressure-queue'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'
import {
  mobileE2EEBinaryPayloadAdmissionBytes,
  mobileE2EETextPayloadAdmissionBytes
} from './mobile-e2ee-outbound-admission'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import type {
  MobileE2EEOutboundMemoryBudget,
  MobileE2EEOutboundSocketMemory
} from './mobile-e2ee-outbound-memory-budget'

export type DesktopMobileE2EEV2OutboundItem =
  | { kind: 'text'; plaintext: string; byteLength?: number }
  | { kind: 'binary'; plaintext: Uint8Array<ArrayBufferLike> }

export function desktopMobileE2EEV2OutboundItemBytes(
  item: DesktopMobileE2EEV2OutboundItem
): number {
  const bytes =
    item.kind === 'text'
      ? item.byteLength !== undefined
        ? item.byteLength <= REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES
          ? item.byteLength
          : Number.POSITIVE_INFINITY
        : mobileE2EETextPayloadAdmissionBytes(item.plaintext)
      : mobileE2EEBinaryPayloadAdmissionBytes(item.plaintext)
  return Number.isFinite(bytes) ? bytes + 82 : bytes
}

export function createDesktopMobileE2EEV2OutboundQueue(args: {
  ws: WebSocket
  session: DesktopMobileE2EEV2Session
  onOverflow: (evidence: WsOutboundOverflowEvidence) => void
  memoryBudget: MobileE2EEOutboundMemoryBudget
  socketMemory: MobileE2EEOutboundSocketMemory
}): WsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem> {
  return createWsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem>({
    // Why: sealing happens only after queue admission, so counters cannot be
    // consumed by an item rejected at the bounded queue boundary.
    send: (item) => {
      if (item.kind === 'text') {
        args.ws.send(args.session.sealText(item.plaintext))
      } else {
        const sealed = args.session.sealBinary(item.plaintext)
        args.ws.send(Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength), {
          binary: true
        })
      }
    },
    byteLengthOf: desktopMobileE2EEV2OutboundItemBytes,
    getBufferedAmount: () => args.ws.bufferedAmount,
    isWritable: () => args.ws.readyState === args.ws.OPEN,
    canSend: (bytes) => args.socketMemory.canSend(bytes),
    claimQueuedBytes: (bytes) => args.memoryBudget.claimQueuedBytes(bytes),
    onOverflow: args.onOverflow
  })
}
