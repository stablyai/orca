import {
  BrowserNetworkTunnelOpcode,
  encodeBrowserNetworkTunnelFrame,
  encodeBrowserNetworkTunnelWindowUpdate,
  type BrowserNetworkTunnelFrame
} from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { BrowserNetworkTunnelSessionOptions } from './browser-network-tunnel-stream-state'

export function sendBrowserNetworkTunnelFrame(
  sendBinary: BrowserNetworkTunnelSessionOptions['sendBinary'],
  frame: BrowserNetworkTunnelFrame
): boolean {
  try {
    return sendBinary(encodeBrowserNetworkTunnelFrame(frame))
  } catch {
    return false
  }
}

// Flush coalesced per-stream credit immediately once it reaches this threshold.
const IMMEDIATE_WINDOW_UPDATE_BYTES = 128 * 1024

export class BrowserNetworkTunnelFrameSender {
  private readonly pendingWindowUpdates = new Map<number, number>()
  private windowUpdateFlushScheduled = false

  constructor(
    private readonly tunnelGeneration: number,
    private readonly sendBinary: BrowserNetworkTunnelSessionOptions['sendBinary'],
    private readonly onRejected?: () => void,
    private readonly canSend?: () => boolean
  ) {}

  send(
    opcode: BrowserNetworkTunnelOpcode,
    streamId: number,
    payload: Uint8Array<ArrayBufferLike> = new Uint8Array()
  ): boolean {
    if (
      opcode === BrowserNetworkTunnelOpcode.Close ||
      opcode === BrowserNetworkTunnelOpcode.Error
    ) {
      this.pendingWindowUpdates.delete(streamId)
    }
    if (this.canSend && !this.canSend()) {
      return false
    }
    const accepted = sendBrowserNetworkTunnelFrame(this.sendBinary, {
      opcode,
      tunnelGeneration: this.tunnelGeneration,
      streamId,
      payload
    })
    if (!accepted) {
      this.pendingWindowUpdates.clear()
      this.onRejected?.()
    }
    return accepted
  }

  /** Grants stream credit; coalesces per-stream updates within the same turn to avoid 1:1 control storms. */
  sendWindowUpdate(streamId: number, credit: number): boolean {
    if (credit === 0) {
      return true
    }
    if (this.canSend && !this.canSend()) {
      return false
    }
    const accumulated = (this.pendingWindowUpdates.get(streamId) ?? 0) + credit
    if (accumulated >= IMMEDIATE_WINDOW_UPDATE_BYTES) {
      this.pendingWindowUpdates.delete(streamId)
      return this.send(
        BrowserNetworkTunnelOpcode.WindowUpdate,
        streamId,
        encodeBrowserNetworkTunnelWindowUpdate(accumulated)
      )
    }
    this.pendingWindowUpdates.set(streamId, accumulated)
    if (!this.windowUpdateFlushScheduled) {
      this.windowUpdateFlushScheduled = true
      queueMicrotask(() => this.flushWindowUpdates())
    }
    return true
  }

  sendError(streamId: number, code: string): boolean {
    return this.send(BrowserNetworkTunnelOpcode.Error, streamId, new TextEncoder().encode(code))
  }

  private flushWindowUpdates(): void {
    this.windowUpdateFlushScheduled = false
    if (this.pendingWindowUpdates.size === 0) {
      return
    }
    if (this.canSend && !this.canSend()) {
      this.pendingWindowUpdates.clear()
      return
    }
    const entries = Array.from(this.pendingWindowUpdates.entries())
    this.pendingWindowUpdates.clear()
    for (const [streamId, credit] of entries) {
      if (
        !this.send(
          BrowserNetworkTunnelOpcode.WindowUpdate,
          streamId,
          encodeBrowserNetworkTunnelWindowUpdate(credit)
        )
      ) {
        return
      }
    }
  }
}
