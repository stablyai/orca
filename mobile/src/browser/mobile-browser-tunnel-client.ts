import {
  BROWSER_NETWORK_TUNNEL_MAX_DATA_BYTES,
  BrowserNetworkTunnelOpcode,
  decodeBrowserNetworkTunnelFrame,
  decodeBrowserNetworkTunnelWindowUpdate,
  encodeBrowserNetworkTunnelFrame,
  encodeBrowserNetworkTunnelOpen,
  encodeBrowserNetworkTunnelWindowUpdate,
  type BrowserNetworkTunnelFrame,
  type BrowserNetworkTunnelOpen
} from '../../../src/shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { MobileBrowserTunnelEvent } from '../../../src/shared/browser/network/tunnels/mobile-browser-tunnel-protocol'
import type { BrowserTunnelFrameChannel } from '../transport/rpc/browser-tunnel-frame-channel'

// Matches the host session's window: credit beyond it is a protocol error. It also caps the host bytes a stream
// holds on the phone until the page takes them; a host that sends past it loses the stream.
const RECEIVE_WINDOW_BYTES = 256 * 1024
const MAX_STREAMS = 128
// Page bytes held for host credit: past the window the page is paused, past the cap the stream fails.
const SEND_PAUSE_BYTES = RECEIVE_WINDOW_BYTES
const SEND_BUFFER_CAP_BYTES = 4 * RECEIVE_WINDOW_BYTES

export type MobileBrowserTunnelStreamSink = {
  opened: () => void
  data: (bytes: Uint8Array) => void
  // The destination finished sending; the page may still write.
  end: () => void
  closed: (reason?: string) => void
  // The bytes held for host credit fell back under the pause line after a write returned false.
  drained?: () => void
}

export type MobileBrowserTunnelStream = {
  // False once the bytes held for host credit pass the pause line: stop reading the page until drained.
  write: (bytes: Uint8Array) => boolean
  // The page took this many bytes of host data, which the host may now send again.
  written: (bytes: number) => void
  // The page finished sending.
  end: () => void
  close: () => void
}

type StreamState = {
  id: number | null
  target: BrowserNetworkTunnelOpen
  sink: MobileBrowserTunnelStreamSink
  sendCredit: number
  // Host bytes handed to the page that it has not taken yet.
  receivedUnwritten: number
  pending: Uint8Array[]
  pendingBytes: number
  paused: boolean
  endRequested: boolean
  halfCloseSent: boolean
}

type MobileBrowserTunnelClientOptions = {
  channel: BrowserTunnelFrameChannel
  // Subscribes to network.mobileBrowserTunnel; the subscription replays on every new socket.
  subscribe: (onEvent: (event: MobileBrowserTunnelEvent) => void) => () => void
  // The host closed the tunnel and ended the subscription; nothing reopens it on this socket.
  onClosed?: () => void
}

/** Carries the phone web view's proxy connections to the host over the tunnel frames desktop uses. */
export class MobileBrowserTunnelClient {
  private generation: number | null = null
  private nextStreamId = 1
  private readonly streams = new Map<number, StreamState>()
  private readonly queued = new Set<StreamState>()
  private readonly unsubscribe: () => void
  private readonly unlisten: () => void
  private closed = false
  // Set by the host's closed event until a new socket replays the subscription.
  private hostClosed = false

  constructor(private readonly options: MobileBrowserTunnelClientOptions) {
    this.unlisten = options.channel.onFrame((bytes) => this.handleFrame(bytes))
    this.unsubscribe = options.subscribe((event) => this.handleEvent(event))
  }

  open(
    target: BrowserNetworkTunnelOpen,
    sink: MobileBrowserTunnelStreamSink
  ): MobileBrowserTunnelStream {
    const state: StreamState = {
      id: null,
      target,
      sink,
      sendCredit: 0,
      receivedUnwritten: 0,
      pending: [],
      pendingBytes: 0,
      paused: false,
      endRequested: false,
      halfCloseSent: false
    }
    if (this.closed || this.hostClosed) {
      sink.closed('tunnel_closed')
    } else if (this.streams.size + this.queued.size >= MAX_STREAMS) {
      sink.closed('stream_limit_exceeded')
    } else if (this.generation === null) {
      this.queued.add(state)
    } else {
      this.start(state)
    }
    return {
      write: (bytes) => this.write(state, bytes),
      written: (bytes) => {
        // Never return more credit than the host sent, or the host sees a window past its own.
        const taken = Math.min(bytes, state.receivedUnwritten)
        if (taken > 0 && state.id !== null && this.streams.get(state.id) === state) {
          state.receivedUnwritten -= taken
          this.send(
            BrowserNetworkTunnelOpcode.WindowUpdate,
            state.id,
            encodeBrowserNetworkTunnelWindowUpdate(taken)
          )
        }
      },
      end: () => {
        state.endRequested = true
        this.flush(state)
      },
      close: () => this.closeStream(state)
    }
  }

  private write(state: StreamState, bytes: Uint8Array): boolean {
    const live =
      this.queued.has(state) || (state.id !== null && this.streams.get(state.id) === state)
    if (!live || bytes.byteLength === 0 || state.endRequested) {
      return true
    }
    state.pending.push(bytes)
    state.pendingBytes += bytes.byteLength
    this.flush(state)
    if (state.pendingBytes > SEND_BUFFER_CAP_BYTES) {
      this.closeStream(state)
      state.sink.closed('send_buffer_full')
      return false
    }
    state.paused ||= state.pendingBytes >= SEND_PAUSE_BYTES
    return !state.paused
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.unlisten()
    this.unsubscribe()
    this.endAll('tunnel_closed')
  }

  private handleEvent(event: MobileBrowserTunnelEvent): void {
    if (this.closed) {
      return
    }
    if (event.type === 'closed') {
      if (event.tunnelGeneration === this.generation) {
        this.generation = null
        this.hostClosed = true
        this.endAll('tunnel_closed')
        this.options.onClosed?.()
      }
      return
    }
    this.hostClosed = false
    if (this.generation !== null) {
      this.endAll('tunnel_restarted')
    }
    this.generation = event.tunnelGeneration
    this.nextStreamId = 1
    const queued = [...this.queued]
    this.queued.clear()
    for (const state of queued) {
      this.start(state)
    }
  }

  private start(state: StreamState): void {
    const id = this.nextStreamId++
    state.id = id
    this.streams.set(id, state)
    if (
      !this.send(BrowserNetworkTunnelOpcode.Open, id, encodeBrowserNetworkTunnelOpen(state.target))
    ) {
      this.drop(state, 'tunnel_send_failed')
    }
  }

  private handleFrame(bytes: Uint8Array): void {
    const frame = decodeBrowserNetworkTunnelFrame(bytes)
    if (!frame || frame.tunnelGeneration !== this.generation) {
      return
    }
    if (frame.opcode === BrowserNetworkTunnelOpcode.Ping) {
      this.send(BrowserNetworkTunnelOpcode.Pong, frame.streamId, frame.payload)
      return
    }
    const state = this.streams.get(frame.streamId)
    if (state) {
      this.handleStreamFrame(state, frame)
    }
  }

  private handleStreamFrame(state: StreamState, frame: BrowserNetworkTunnelFrame): void {
    switch (frame.opcode) {
      case BrowserNetworkTunnelOpcode.Opened:
        this.send(
          BrowserNetworkTunnelOpcode.WindowUpdate,
          frame.streamId,
          encodeBrowserNetworkTunnelWindowUpdate(RECEIVE_WINDOW_BYTES)
        )
        state.sink.opened()
        return
      case BrowserNetworkTunnelOpcode.WindowUpdate:
        state.sendCredit += decodeBrowserNetworkTunnelWindowUpdate(frame.payload) ?? 0
        this.flush(state)
        return
      case BrowserNetworkTunnelOpcode.Data:
        if (frame.payload.byteLength === 0) {
          return
        }
        if (state.receivedUnwritten + frame.payload.byteLength > RECEIVE_WINDOW_BYTES) {
          // The host ignored the window; holding its bytes would grow phone memory without bound.
          this.closeStream(state)
          state.sink.closed('receive_window_exceeded')
          return
        }
        state.receivedUnwritten += frame.payload.byteLength
        // Credit returns through `written` once the page took the bytes, so a slow page slows the host.
        state.sink.data(frame.payload)
        return
      case BrowserNetworkTunnelOpcode.HalfClose:
        state.sink.end()
        return
      case BrowserNetworkTunnelOpcode.Close:
        this.drop(state)
        return
      case BrowserNetworkTunnelOpcode.Error:
        this.drop(state, new TextDecoder().decode(frame.payload))
        return
      case BrowserNetworkTunnelOpcode.Open:
      case BrowserNetworkTunnelOpcode.Ping:
      case BrowserNetworkTunnelOpcode.Pong:
        // Hosts never open streams toward the phone; heartbeats are answered before stream lookup.
        return
    }
  }

  private flush(state: StreamState): void {
    if (state.id === null || !this.streams.has(state.id)) {
      return
    }
    while (state.pending.length > 0 && state.sendCredit > 0) {
      const head = state.pending[0]!
      const size = Math.min(
        head.byteLength,
        state.sendCredit,
        BROWSER_NETWORK_TUNNEL_MAX_DATA_BYTES
      )
      if (!this.send(BrowserNetworkTunnelOpcode.Data, state.id, head.subarray(0, size))) {
        this.drop(state, 'tunnel_send_failed')
        return
      }
      state.sendCredit -= size
      state.pendingBytes -= size
      if (size === head.byteLength) {
        state.pending.shift()
      } else {
        state.pending[0] = head.subarray(size)
      }
    }
    if (state.paused && state.pendingBytes < SEND_PAUSE_BYTES) {
      state.paused = false
      state.sink.drained?.()
    }
    if (state.endRequested && state.pending.length === 0 && !state.halfCloseSent) {
      state.halfCloseSent = true
      this.send(BrowserNetworkTunnelOpcode.HalfClose, state.id)
    }
  }

  private closeStream(state: StreamState): void {
    if (this.queued.delete(state)) {
      return
    }
    if (state.id !== null && this.streams.get(state.id) === state) {
      this.streams.delete(state.id)
      this.send(BrowserNetworkTunnelOpcode.Close, state.id)
    }
  }

  private drop(state: StreamState, reason?: string): void {
    if (state.id !== null && this.streams.get(state.id) === state) {
      this.streams.delete(state.id)
      state.sink.closed(reason)
    }
  }

  private endAll(reason: string): void {
    const states = [...this.queued, ...this.streams.values()]
    this.queued.clear()
    this.streams.clear()
    for (const state of states) {
      state.sink.closed(reason)
    }
  }

  private send(
    opcode: BrowserNetworkTunnelOpcode,
    streamId: number,
    payload?: Uint8Array
  ): boolean {
    if (this.generation === null) {
      return false
    }
    return this.options.channel.send(
      encodeBrowserNetworkTunnelFrame({
        opcode,
        tunnelGeneration: this.generation,
        streamId,
        payload: payload ?? new Uint8Array()
      })
    )
  }
}
