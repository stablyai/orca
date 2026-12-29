import type { WebSocket } from 'ws'
import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue,
  type WsOutboundOverflowEvidence
} from '../../../../../shared/network/websocket/ws-outbound-backpressure-queue'
import { laneSocketOf } from '../relay-link-lane-socket'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'
import {
  mobileE2EEBinaryPayloadAdmissionBytes,
  mobileE2EETextPayloadAdmissionBytes
} from './mobile-e2ee-outbound-admission'
import {
  REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES,
  REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES,
  REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES
} from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import type {
  MobileE2EEOutboundMemoryBudget,
  MobileE2EEOutboundSocketMemory
} from './mobile-e2ee-outbound-memory-budget'

// Cap per-socket TCP send bufferbloat so probes and interactive replies aren't stranded behind multi-MB bulk bursts on mobile/DERP links.
const MOBILE_E2EE_V2_SOFT_CAP_BYTES = 512 * 1024

export type DesktopMobileE2EEV2OutboundItem =
  | { kind: 'text'; plaintext: string; byteLength?: number }
  | { kind: 'binary'; plaintext: Uint8Array<ArrayBufferLike> }

export function desktopMobileE2EEV2PlaintextAdmissionBytes(
  item: DesktopMobileE2EEV2OutboundItem
): number {
  const bytes =
    item.kind === 'text'
      ? item.byteLength !== undefined
        ? item.byteLength <= REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES
          ? item.byteLength
          : Number.POSITIVE_INFINITY
        : mobileE2EETextPayloadAdmissionBytes(item.plaintext)
      : mobileE2EEBinaryPayloadAdmissionBytes(
          item.plaintext,
          REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES
        )
  return Number.isFinite(bytes) ? bytes + REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES : bytes
}

export function desktopMobileE2EEV2OutboundItemBytes(
  item: DesktopMobileE2EEV2OutboundItem
): number {
  const sealedBytes = desktopMobileE2EEV2PlaintextAdmissionBytes(item)
  if (!Number.isFinite(sealedBytes)) {
    return sealedBytes
  }
  // Keep sealed binary frames within Relay's 8 MiB wire limit after adding the 82-byte v2 envelope.
  if (item.kind === 'binary' && sealedBytes > REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES) {
    return Number.POSITIVE_INFINITY
  }
  return sealedBytes
}

export function createDesktopMobileE2EEV2OutboundQueue(args: {
  ws: WebSocket
  session: DesktopMobileE2EEV2Session
  onOverflow: (evidence: WsOutboundOverflowEvidence) => void
  memoryBudget: MobileE2EEOutboundMemoryBudget
  socketMemory: MobileE2EEOutboundSocketMemory
}): WsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem> {
  const lane = laneSocketOf(args.ws)
  return createWsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem>({
    // Why: sealing happens only after queue admission, so counters cannot be
    // consumed by an item rejected at the bounded queue boundary.
    send: (item, priority) => {
      lane?.sendNextAs(priority)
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
    getBufferedAmount: (priority) =>
      lane ? lane.bufferedAmountFor(priority) : args.ws.bufferedAmount,
    isWritable: () => args.ws.readyState === args.ws.OPEN,
    canSend: (bytes) => args.socketMemory.canSend(bytes),
    claimQueuedBytes: (bytes) => args.memoryBudget.claimQueuedBytes(bytes),
    softCapBytes: MOBILE_E2EE_V2_SOFT_CAP_BYTES,
    onOverflow: args.onOverflow
  })
}
