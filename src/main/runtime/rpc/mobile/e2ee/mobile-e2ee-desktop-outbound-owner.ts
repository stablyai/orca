import type { WebSocket } from 'ws'
import type {
  WsOutboundBackpressureQueue,
  WsOutboundEnqueueOptions,
  WsOutboundEnqueueResult,
  WsOutboundQueuePriority
} from '../../../../../shared/network/websocket/ws-outbound-backpressure-queue'
import {
  createLegacyMobileE2EEReplyQueue,
  type MobileE2EEOutboundBudgetClose,
  type MobileE2EEOutboundCap
} from './mobile-e2ee-outbound-admission'
import { encryptBytes } from '../../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import {
  createDesktopMobileE2EEV2OutboundQueue,
  desktopMobileE2EEV2OutboundItemBytes,
  desktopMobileE2EEV2PlaintextAdmissionBytes,
  type DesktopMobileE2EEV2OutboundItem
} from './mobile-e2ee-v2-desktop-outbound'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'
import { REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import type { MobileE2EETransport } from '#shared/remote-runtime/e2ee/mobile-e2ee-v2-contract'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import {
  createMobileE2EEOutboundMemoryBudget,
  type MobileE2EEOutboundMemoryBudget,
  type MobileE2EEOutboundSocketMemory
} from './mobile-e2ee-outbound-memory-budget'
import type { RpcBinarySendOptions } from '../../transports/rpc-binary-sender'
import type { RuntimeClientCapabilities } from '../../callers/runtime-client-capabilities'
import { compressMobileE2EEV2Item } from './mobile-e2ee-v2-compressed-frame'
import {
  PACED_FRAMES_CLIENT_CAPABILITY,
  readPacedReceipt
} from '#shared/remote-runtime/e2ee/paired-e2ee-paced-frame'
import { loadPacedFramesRollout, pacedFramesEnabled } from './mobile-paced-frames-rollout'
import { MobileE2EEDeliveryWindow } from './mobile-e2ee-delivery-window'

// Liveness probes, auth control frames, and interactive chat/terminal input jump ahead of parked bulk responses.
const HIGH_PRIORITY_MOBILE_E2EE_RPC_METHODS = [
  'status.get',
  'agentSession.send',
  'agentSession.cancel',
  'agentSession.continueInterrupted',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessageMove',
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessagesResume',
  'agentSession.queuedMessagesSendAll',
  'agentSession.liveTextShown',
  'terminal.send',
  'terminal.ackOutput',
  'terminal.focus'
] as const satisfies readonly RpcMethodName[]

const HIGH_PRIORITY_MOBILE_E2EE_METHODS = new Set<string>([
  'control',
  ...HIGH_PRIORITY_MOBILE_E2EE_RPC_METHODS
])

// Bundle downloads run for minutes on a slow link, often in the background, so everything else passes them.
const BULK_MOBILE_E2EE_METHODS = new Set<string>([
  'mobileWeb.bundle.chunk',
  'mobileWeb.bundle.range',
  'mobileWeb.bundle.brotliRange',
  'mobileWeb.bundle.packStream'
] satisfies readonly RpcMethodName[])

function isHighPriorityMobileE2EEMethod(method: string): boolean {
  return HIGH_PRIORITY_MOBILE_E2EE_METHODS.has(method)
}

export class MobileE2EEDesktopOutboundOwner {
  private readonly memoryBudget: MobileE2EEOutboundMemoryBudget
  private readonly socketMemory: MobileE2EEOutboundSocketMemory | null
  // Why: one queue per protocol for text and binary so same-lane frames stay ordered and never drop silently.
  private legacyQueue: WsOutboundBackpressureQueue<string | Buffer> | null = null
  private v2Queue: WsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem> | null = null
  private deliveryWindow: MobileE2EEDeliveryWindow | null = null
  private paced: boolean | null = null
  private splitting = true
  // Bytes each phone request's replies queued since the backlog was last empty; names an overflow's cause.
  private readonly backlogBytes = new Map<string, number>()

  constructor(
    private readonly ws: WebSocket,
    private readonly isLegacyKeyed: () => boolean,
    private readonly onClose: (close: MobileE2EEOutboundBudgetClose) => void,
    private readonly clientCapabilities: RuntimeClientCapabilities,
    private readonly transport: MobileE2EETransport,
    memoryBudget: MobileE2EEOutboundMemoryBudget = createMobileE2EEOutboundMemoryBudget()
  ) {
    this.memoryBudget = memoryBudget
    void loadPacedFramesRollout()
    this.socketMemory = memoryBudget.registerBufferedAmount(() => ws.bufferedAmount)
  }

  sendLegacyFrame(frame: string): boolean {
    if (this.socketMemory?.canSend(frame.length) !== true || this.ws.readyState !== this.ws.OPEN) {
      this.overflow(this.socketMemory ? 'bufferedBytes' : 'socketSources', 'control')
      return false
    }
    this.ws.send(frame)
    return true
  }

  enqueueLegacyText(frame: string, method: string): boolean {
    const queue = this.legacy()
    return queue ? this.enqueue(queue, frame, frame.length, method) : false
  }

  enqueueLegacyBinary(
    bytes: Uint8Array<ArrayBufferLike>,
    sharedKey: Uint8Array,
    method: string,
    options?: RpcBinarySendOptions
  ): boolean | 'backlogged' {
    const queue = this.legacy()
    if (!queue) {
      return false
    }
    // Why: idleness is judged on the sealed size (+40) before sealing, so a skipped frame costs no encryption.
    if (options?.dropWhenBacklogged && !queue.isIdle(bytes.byteLength + 40)) {
      return 'backlogged'
    }
    const sealed = Buffer.from(encryptBytes(bytes, sharedKey))
    return this.enqueue(queue, sealed, sealed.byteLength, method)
  }

  /** Takes the receipts out of a client's binary frames and passes on the rest. */
  receive(
    frame: Uint8Array<ArrayBufferLike>,
    onFrame: ((frame: Uint8Array<ArrayBufferLike>) => void) | null
  ): void {
    const receipt = this.deliveryWindow && readPacedReceipt(frame)
    if (receipt === null) {
      onFrame?.(frame)
      return
    }
    this.deliveryWindow?.acceptReceipt(receipt)
    this.v2Queue?.flush()
  }

  // Relay only: a direct link has no hop hiding its backlog. Once on, the window and lanes stay for the
  // connection, so a flag turned off can't reorder a download.
  private pacedWindow(): MobileE2EEDeliveryWindow | null {
    if (
      this.paced === null &&
      this.transport === 'relay' &&
      this.clientCapabilities.current.includes(PACED_FRAMES_CLIENT_CAPABILITY)
    ) {
      this.paced = pacedFramesEnabled()
      this.deliveryWindow = this.paced ? new MobileE2EEDeliveryWindow() : null
    }
    return this.deliveryWindow
  }

  /** False for good once the flag goes off, so a live session stops splitting too. */
  private splitsFrames(): boolean {
    this.splitting &&= pacedFramesEnabled() !== false
    return this.splitting
  }

  enqueueV2(
    plain: DesktopMobileE2EEV2OutboundItem,
    session: DesktopMobileE2EEV2Session,
    method: string,
    options?: RpcBinarySendOptions
  ): boolean | 'backlogged' {
    const plainBytes = desktopMobileE2EEV2PlaintextAdmissionBytes(plain)
    if (!Number.isFinite(plainBytes)) {
      this.onClose({ emitter: 'size', cap: 'maxFrameBytes', top_method: method })
      return false
    }
    if (!this.socketMemory) {
      this.overflow('socketSources')
      return false
    }
    this.v2Queue ??= createDesktopMobileE2EEV2OutboundQueue({
      ws: this.ws,
      session,
      memoryBudget: this.memoryBudget,
      socketMemory: this.socketMemory,
      deliveryWindow: () => this.pacedWindow(),
      splitsFrames: () => this.splitsFrames(),
      onOverflow: (evidence) => this.overflow(evidence.cap)
    })
    // Other binary frames (terminal output, screencast, channels) stay on the normal lane.
    const priority: WsOutboundQueuePriority =
      plain.kind === 'text' && isHighPriorityMobileE2EEMethod(method)
        ? 'high'
        : BULK_MOBILE_E2EE_METHODS.has(method) && this.pacedWindow()
          ? 'bulk'
          : 'normal'
    // Drop backlogged frames before running synchronous gzip compression.
    if (options?.dropWhenBacklogged && !this.v2Queue.isIdle(plainBytes, priority)) {
      return 'backlogged'
    }
    const itemWithBytes: DesktopMobileE2EEV2OutboundItem =
      plain.kind === 'text'
        ? { ...plain, byteLength: plainBytes - REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES }
        : plain
    const item = compressMobileE2EEV2Item(itemWithBytes, this.clientCapabilities.current, options)
    const bytes = desktopMobileE2EEV2OutboundItemBytes(item)
    if (!Number.isFinite(bytes)) {
      this.onClose({ emitter: 'size', cap: 'maxFrameBytes', top_method: method })
      return false
    }
    if (options?.dropWhenBacklogged && !this.v2Queue.isIdle(bytes, priority)) {
      return 'backlogged'
    }
    return this.enqueue(this.v2Queue, item, bytes, method, priority)
  }

  /** A frame a share's lane already sealed: sent as it is, and in its lane's own order. */
  enqueueLaneFrame(
    plaintext: Uint8Array,
    options: WsOutboundEnqueueOptions
  ): WsOutboundEnqueueResult | null {
    return this.v2Queue?.enqueueCancelable({ kind: 'binary', plaintext }, options) ?? null
  }

  private enqueue<T>(
    queue: WsOutboundBackpressureQueue<T>,
    frame: T,
    bytes: number,
    method: string,
    priority: WsOutboundQueuePriority = 'normal'
  ): boolean {
    if (queue.queuedBytes() === 0) {
      this.backlogBytes.clear()
    }
    this.backlogBytes.set(method, (this.backlogBytes.get(method) ?? 0) + bytes)
    return queue.enqueue(frame, { priority })
  }

  /** `method` names a frame that never reached the queue; otherwise the backlog's largest. */
  private overflow(cap: MobileE2EEOutboundCap, method?: string): void {
    let top: [string, number] | undefined
    for (const entry of this.backlogBytes) {
      if (!top || entry[1] > top[1]) {
        top = entry
      }
    }
    const topMethod = method ?? top?.[0]
    this.onClose({ emitter: 'queue', cap, ...(topMethod ? { top_method: topMethod } : {}) })
  }

  private legacy(): WsOutboundBackpressureQueue<string | Buffer> | null {
    if (!this.socketMemory) {
      this.overflow('socketSources')
      return null
    }
    this.legacyQueue ??= createLegacyMobileE2EEReplyQueue({
      ws: this.ws,
      isKeyed: this.isLegacyKeyed,
      memoryBudget: this.memoryBudget,
      socketMemory: this.socketMemory,
      onOverflow: (evidence) => this.overflow(evidence.cap)
    })
    return this.legacyQueue
  }

  dispose(): void {
    this.legacyQueue?.dispose()
    this.legacyQueue = null
    this.v2Queue?.dispose()
    this.v2Queue = null
    this.socketMemory?.release()
  }
}
