import {
  BINARY_CHANNEL_HEADER_BYTES,
  isBinaryChannelKind
} from '../../../../shared/remote-runtime/protocol/runtime-binary-channel'
import {
  peekTerminalStreamOpcode,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import type { RpcRequest } from '../core'
import { isIdleExemptRequest } from '../mobile/mobile-socket-idle-passive'
import { classifyRuntimeLongPoll } from './runtime-rpc-long-poll'

const USE_PAUSE_MS = 30_000
/** Desktops poll in bursts about 30 s apart, so this lands well before the next one. */
const MESSAGE_PAUSE_MS = 10_000
const RUNNING_RECHECK_MS = 1_000

// Sent by the app while output runs; nobody waits for them.
const FLOW_CONTROL: ReadonlySet<number | undefined> = new Set([
  TerminalStreamOpcode.Ack,
  TerminalStreamOpcode.SetOutputPaused,
  TerminalStreamOpcode.SetOutputCadence
])

/** When clients last typed or asked for something, so a stall can be placed where nobody meets it. */
class ClientPause {
  private lastUseAt = performance.now()
  private lastMessageAt = this.lastUseAt
  private running = 0

  /** Milliseconds until nobody has used this server for a while; 0 when that is now. */
  untilPause({ fromPolls }: { fromPolls: boolean }): number {
    const now = performance.now()
    return Math.max(
      0,
      this.running > 0 ? RUNNING_RECHECK_MS : 0,
      this.lastUseAt + USE_PAUSE_MS - now,
      fromPolls ? this.lastMessageAt + MESSAGE_PAUSE_MS - now : 0
    )
  }

  async track<T>(
    request: RpcRequest,
    isStreamingMethod: (method: string) => boolean,
    work: () => Promise<T>
  ): Promise<T> {
    const isUse = !isIdleExemptRequest(request, isStreamingMethod)
    // Subscriptions and long polls stay open without anybody waiting for an answer now.
    const isAwaited = !isStreamingMethod(request.method) && !classifyRuntimeLongPoll(request)
    this.note(isUse)
    if (!isAwaited) {
      return work()
    }
    this.running += 1
    try {
      return await work()
    } finally {
      this.running -= 1
      this.note(isUse)
    }
  }

  noteBinaryFrame(bytes: Uint8Array<ArrayBufferLike>): void {
    const start = isBinaryChannelKind(bytes) ? BINARY_CHANNEL_HEADER_BYTES : 0
    if (!FLOW_CONTROL.has(peekTerminalStreamOpcode(bytes, start))) {
      this.note(true)
    }
  }

  private note(isUse: boolean): void {
    this.lastMessageAt = performance.now()
    if (isUse) {
      this.lastUseAt = this.lastMessageAt
    }
  }
}

export const clientPause = new ClientPause()
