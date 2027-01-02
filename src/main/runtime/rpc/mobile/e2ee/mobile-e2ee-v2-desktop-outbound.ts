import type { WebSocket } from 'ws'
import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue,
  type WsOutboundOverflowEvidence
} from '#shared/network/websocket/ws-outbound-backpressure-queue'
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
} from '#shared/remote-runtime/remote-runtime-memory-limits'
import {
  encodePacedPart,
  type PacedLane
} from '#shared/remote-runtime/e2ee/paired-e2ee-paced-frame'
import type { MobileE2EEDeliveryWindow } from './mobile-e2ee-delivery-window'
import type {
  MobileE2EEOutboundMemoryBudget,
  MobileE2EEOutboundSocketMemory
} from './mobile-e2ee-outbound-memory-budget'

// Cap per-socket TCP send bufferbloat so probes and interactive replies aren't stranded behind multi-MB bulk bursts on mobile/DERP links.
const MOBILE_E2EE_V2_SOFT_CAP_BYTES = 512 * 1024

export type DesktopMobileE2EEV2OutboundItem =
  | { kind: 'text'; plaintext: string; byteLength?: number }
  | { kind: 'binary'; plaintext: Uint8Array<ArrayBufferLike> }

type PacedPartItem = {
  kind: 'part'
  lane: PacedLane
  payloadKind: 'text' | 'binary'
  bytes: Uint8Array
  final: boolean
}
type QueuedItem = DesktopMobileE2EEV2OutboundItem | PacedPartItem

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

function queuedItemBytes(item: QueuedItem): number {
  return item.kind === 'part'
    ? item.bytes.byteLength + REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES
    : desktopMobileE2EEV2OutboundItemBytes(item)
}

function takePacedPart(
  item: QueuedItem,
  lane: PacedLane,
  window: MobileE2EEDeliveryWindow
): { part: QueuedItem; rest: PacedPartItem | null } {
  const partBytes = window.partBytes()
  if (item.kind !== 'part') {
    const itemBytes = queuedItemBytes(item)
    if (itemBytes <= partBytes && !window.needsReceipt(itemBytes)) {
      return { part: item, rest: null }
    }
  }
  const whole: PacedPartItem =
    item.kind === 'part'
      ? item
      : {
          kind: 'part',
          lane,
          payloadKind: item.kind,
          bytes: item.kind === 'text' ? Buffer.from(item.plaintext, 'utf8') : item.plaintext,
          final: true
        }
  return whole.bytes.byteLength <= partBytes
    ? { part: whole, rest: null }
    : {
        part: { ...whole, bytes: whole.bytes.subarray(0, partBytes), final: false },
        rest: { ...whole, bytes: whole.bytes.subarray(partBytes) }
      }
}

export function createDesktopMobileE2EEV2OutboundQueue(args: {
  ws: WebSocket
  session: DesktopMobileE2EEV2Session
  onOverflow: (evidence: WsOutboundOverflowEvidence) => void
  memoryBudget: MobileE2EEOutboundMemoryBudget
  socketMemory: MobileE2EEOutboundSocketMemory
  /** Null while the phone can't read parts or answer with receipts. */
  deliveryWindow: () => MobileE2EEDeliveryWindow | null
  /** False once pacing was turned off: frames go whole, and a started one ends with its rest. */
  splitsFrames: () => boolean
}): WsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem> {
  const lane = laneSocketOf(args.ws)
  return createWsOutboundBackpressureQueue<QueuedItem>({
    // Why: sealing happens only after queue admission, so counters cannot be
    // consumed by an item rejected at the bounded queue boundary.
    send: (item, priority) => {
      lane?.sendNextAs(priority)
      const window = args.deliveryWindow()
      if (item.kind === 'text') {
        window?.noteSent(queuedItemBytes(item))
        args.ws.send(args.session.sealText(item.plaintext))
        return
      }
      let plaintext: Uint8Array
      if (item.kind === 'part') {
        const receipt = window!.sendWithReceipt(queuedItemBytes(item))
        plaintext = encodePacedPart({ ...item, receipt })
      } else {
        window?.noteSent(queuedItemBytes(item))
        plaintext = item.plaintext
      }
      const sealed = args.session.sealBinary(plaintext)
      args.ws.send(Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength), {
        binary: true
      })
    },
    byteLengthOf: queuedItemBytes,
    pacing: () => {
      const window = args.deliveryWindow()
      return (
        window && {
          opensInMs: () => (args.splitsFrames() ? window.opensInMs() : 0),
          partBytes: () => window.partBytes(),
          takePart: (item, lane) =>
            args.splitsFrames() ? takePacedPart(item, lane, window) : { part: item, rest: null }
        }
      )
    },
    getBufferedAmount: (priority) =>
      lane ? lane.bufferedAmountFor(priority) : args.ws.bufferedAmount,
    isWritable: () => args.ws.readyState === args.ws.OPEN,
    canSend: (bytes) => args.socketMemory.canSend(bytes),
    claimQueuedBytes: (bytes) => args.memoryBudget.claimQueuedBytes(bytes),
    softCapBytes: MOBILE_E2EE_V2_SOFT_CAP_BYTES,
    onOverflow: args.onOverflow
  })
}
