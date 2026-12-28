import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  getRemoteRuntimeTerminalMultiplexer,
  resetRemoteRuntimeTerminalMultiplexersForTests
} from './registry/remote-runtime-terminal-multiplexer-registry'
import {
  REMOTE_TERMINAL_DELIVERY_STALL_TIMEOUT_MS,
  createRemoteTerminalStreamWatchdog
} from './recovery/remote-terminal-stream-watchdog'
import type { RemoteRuntimeMultiplexedTerminal } from './remote-terminal-stream-contracts'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import { stubRuntimeEnvironmentBridge } from '../../rpc/testing/runtime-environment-bridge-fixture'

// Simulate multiplex Output drops under websocket backpressure: UTF-16 high-water seq exposes loss, and the real client must resync instead of painting corrupt output.

type SubscribeCallbacks = {
  onResponse: (response: unknown) => void
  onBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
  onError?: (error: { message: string }) => void
  onClose?: () => void
}

/**
 * Minimal server that mimics src/main/runtime/rpc/methods/terminal.ts's multiplex
 * output path: Output frames carry a monotonic UTF-16 high-water `seq`, and a
 * SnapshotRequest is answered with an initial-style snapshot (no requestId).
 */
class FakeMultiplexServer {
  private cursorUnits = 0
  private streamId = 0
  dropNextOutput = false
  droppedFrames = 0
  holdNextManualSnapshot = false
  unavailableNextManualSnapshot = false
  truncateNextRecoverySnapshot = false
  unavailableNextRecoverySnapshot = false
  dropNextRecoverySnapshotEnd = false
  dropNextManualSnapshotScrollback = false
  holdNextRecoverySnapshot = false
  streamNextRecoverySnapshot = false
  snapshotRequests: (number | undefined)[] = []
  snapshotRequestRows: (number | undefined)[] = []
  private heldManualRequestId: number | null = null
  private heldRecoverySnapshot = false
  private snapshotData = 'INITIAL'

  constructor(
    private readonly toClient: (bytes: Uint8Array<ArrayBufferLike>) => void,
    private readonly onServerSideDrop?: () => void
  ) {}

  /** Client -> server frames arrive here (Subscribe / SnapshotRequest / Input). */
  receive(bytes: Uint8Array<ArrayBufferLike>): void {
    const frame = decodeTerminalStreamFrame(bytes)
    if (!frame) {
      return
    }
    if (frame.opcode === TerminalStreamOpcode.Subscribe) {
      const payload = decodeTerminalStreamJson<{ streamId: number }>(frame.payload)
      this.streamId = payload?.streamId ?? 0
      this.sendSnapshot()
      return
    }
    if (frame.opcode === TerminalStreamOpcode.SnapshotRequest) {
      const payload = decodeTerminalStreamJson<{ requestId?: number; scrollbackRows?: number }>(
        frame.payload
      )
      this.snapshotRequests.push(payload?.requestId)
      this.snapshotRequestRows.push(payload?.scrollbackRows)
      if (typeof payload?.requestId === 'number' && this.unavailableNextManualSnapshot) {
        this.unavailableNextManualSnapshot = false
        this.sendSnapshot(payload.requestId, { unavailable: 'no-serializable-buffer' })
        return
      }
      if (typeof payload?.requestId === 'number' && this.holdNextManualSnapshot) {
        this.holdNextManualSnapshot = false
        this.heldManualRequestId = payload.requestId
        return
      }
      // Snapshot serializes current host buffer, including all missed output.
      this.snapshotData = 'RECOVERED'
      if (typeof payload?.requestId !== 'number' && this.holdNextRecoverySnapshot) {
        // The reply's binary frames were all dropped under backpressure.
        this.holdNextRecoverySnapshot = false
        this.heldRecoverySnapshot = true
        return
      }
      if (typeof payload?.requestId !== 'number' && this.streamNextRecoverySnapshot) {
        // A slow link: the reply starts now and its chunks trickle in later.
        this.streamNextRecoverySnapshot = false
        this.send(
          TerminalStreamOpcode.SnapshotStart,
          encodeTerminalStreamJson({ cols: 80, rows: 24, seq: this.cursorUnits }),
          0
        )
        return
      }
      if (typeof payload?.requestId !== 'number' && this.truncateNextRecoverySnapshot) {
        this.truncateNextRecoverySnapshot = false
        this.sendSnapshot(undefined, { truncated: true })
        return
      }
      if (typeof payload?.requestId !== 'number' && this.unavailableNextRecoverySnapshot) {
        this.unavailableNextRecoverySnapshot = false
        this.sendSnapshot(undefined, { unavailable: 'no-serializable-buffer' })
        return
      }
      if (typeof payload?.requestId !== 'number' && this.dropNextRecoverySnapshotEnd) {
        this.dropNextRecoverySnapshotEnd = false
        this.sendSnapshot(undefined, { omitEnd: true })
        return
      }
      if (typeof payload?.requestId === 'number' && this.dropNextManualSnapshotScrollback) {
        this.dropNextManualSnapshotScrollback = false
        this.sendSnapshot(payload.requestId, {
          droppedScrollbackAnsi: true,
          data: '\x1b[?1049hALT'
        })
        return
      }
      this.sendSnapshot(payload?.requestId)
    }
  }

  private send(opcode: TerminalStreamOpcode, payload: Uint8Array, seq: number): void {
    this.toClient(encodeTerminalStreamFrame({ opcode, streamId: this.streamId, seq, payload }))
  }

  private sendSnapshot(
    requestId?: number,
    options?: {
      truncated?: boolean
      omitEnd?: boolean
      unavailable?: string
      droppedScrollbackAnsi?: boolean
      data?: string
    }
  ): void {
    this.send(
      TerminalStreamOpcode.SnapshotStart,
      encodeTerminalStreamJson({
        cols: 80,
        rows: 24,
        seq: options?.truncated ? undefined : this.cursorUnits,
        requestId,
        truncated: options?.truncated,
        unavailable: options?.unavailable,
        ...(options?.droppedScrollbackAnsi ? { droppedScrollbackAnsi: true } : {})
      }),
      0
    )
    if (!options?.truncated && !options?.unavailable) {
      this.send(
        TerminalStreamOpcode.SnapshotChunk,
        encodeTerminalStreamText(options?.data ?? this.snapshotData),
        0
      )
    }
    if (!options?.omitEnd) {
      this.send(TerminalStreamOpcode.SnapshotEnd, new Uint8Array(), 0)
    }
  }

  pushRecoverySnapshot(options: { droppedScrollbackAnsi?: boolean; data?: string }): void {
    this.sendSnapshot(undefined, options)
  }

  /** The host dropped output for this slow viewer and repaints it unasked. */
  pushRecovery(): void {
    this.send(
      TerminalStreamOpcode.SnapshotStart,
      encodeTerminalStreamJson({
        cols: 80,
        rows: 24,
        seq: this.cursorUnits,
        reason: 'ack-pending-overflow'
      }),
      0
    )
    this.send(TerminalStreamOpcode.SnapshotChunk, encodeTerminalStreamText('PUSHED'), 0)
    this.send(TerminalStreamOpcode.SnapshotEnd, new Uint8Array(), 0)
  }

  /** Emit an Output chunk, honoring simulated websocket backpressure. */
  output(text: string): void {
    const startSeq = this.cursorUnits
    this.cursorUnits += text.length
    if (this.dropNextOutput) {
      // Dropped frames never reach client, but host high-water advances so next output exposes the gap.
      this.dropNextOutput = false
      this.droppedFrames += 1
      this.onServerSideDrop?.()
      return
    }
    void startSeq
    this.send(TerminalStreamOpcode.Output, encodeTerminalStreamText(text), this.cursorUnits)
  }

  malformedOutputSpan(): void {
    this.send(
      TerminalStreamOpcode.OutputSpan,
      encodeTerminalStreamJson({ data: 'framing must not render' }),
      this.cursorUnits
    )
  }

  replaySnapshotCoveredOutput(text: string): void {
    this.send(TerminalStreamOpcode.Output, encodeTerminalStreamText(text), this.cursorUnits)
  }

  flushHeldManualSnapshot(): void {
    if (this.heldManualRequestId === null) {
      throw new Error('No manual snapshot is held')
    }
    const requestId = this.heldManualRequestId
    this.heldManualRequestId = null
    this.snapshotData = 'MANUAL'
    this.sendSnapshot(requestId)
  }

  streamRecoveryChunk(text: string): void {
    this.send(TerminalStreamOpcode.SnapshotChunk, encodeTerminalStreamText(text), 0)
  }

  endStreamedRecovery(): void {
    this.send(TerminalStreamOpcode.SnapshotEnd, new Uint8Array(), 0)
  }

  flushHeldRecoverySnapshot(): void {
    if (!this.heldRecoverySnapshot) {
      throw new Error('No recovery snapshot is held')
    }
    this.heldRecoverySnapshot = false
    this.sendSnapshot()
  }
}

describe('remote terminal frame-drop resync', () => {
  const unsubscribe = vi.fn()
  let server: FakeMultiplexServer
  let subscribe: ReturnType<typeof vi.fn>
  let subscriptionCallbacks: SubscribeCallbacks

  beforeEach(() => {
    vi.clearAllMocks()
    resetRemoteRuntimeTerminalMultiplexersForTests()
    replaceRuntimeEnvironmentRevisions([])

    subscribe = vi.fn(async (_args: unknown, callbacks: SubscribeCallbacks) => {
      subscriptionCallbacks = callbacks
      server = new FakeMultiplexServer((bytes) => callbacks.onBinary?.(bytes))
      queueMicrotask(() => callbacks.onResponse({ ok: true, result: { type: 'ready' } }))
      return {
        unsubscribe,
        sendBinary: (bytes: Uint8Array<ArrayBufferLike>) => server.receive(bytes)
      }
    })

    stubRuntimeEnvironmentBridge({ subscribe })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function subscribeClient(): Promise<{
    data: string[]
    metas: { seq?: number; rawLength?: number; transformed?: boolean }[]
    snapshots: string[]
    gapRecoveries: number
    stream: RemoteRuntimeMultiplexedTerminal
  }> {
    const data: string[] = []
    const metas: { seq?: number; rawLength?: number; transformed?: boolean }[] = []
    const snapshots: string[] = []
    let gapRecoveries = 0
    const multiplexer = getRemoteRuntimeTerminalMultiplexer('env-1')
    const stream = await multiplexer.subscribeTerminal({
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' },
      callbacks: {
        onData: (chunk, meta) => {
          data.push(chunk)
          metas.push(meta ?? {})
        },
        onSnapshot: (chunk) => snapshots.push(chunk),
        onOutputGapRecovered: () => {
          gapRecoveries += 1
        }
      }
    })
    // Let the initial snapshot round-trip settle.
    await Promise.resolve()
    await Promise.resolve()
    return {
      data,
      metas,
      snapshots,
      get gapRecoveries() {
        return gapRecoveries
      },
      stream
    }
  }

  it('reconciles multibyte output when a delayed recovery snapshot arrives', async () => {
    const { data, snapshots, stream } = await subscribeClient()
    try {
      server.holdNextRecoverySnapshot = true

      server.output('é')
      server.output('界')
      server.dropNextOutput = true
      server.output('🙂')
      server.output('ccc')
      server.output('ddd')
      server.output('eee')

      expect(data).toEqual(['é', '界', 'ddd', 'eee'])
      expect(snapshots).toEqual(['INITIAL'])

      server.flushHeldRecoverySnapshot()
      expect(snapshots).toEqual(['INITIAL', '\x1b[?2026l\x1b[2J\x1b[3J\x1b[HRECOVERED'])

      // A replay covered by the authoritative snapshot must not duplicate.
      server.replaySnapshotCoveredOutput('eee')
      server.output('fff')
      expect(data).toEqual(['é', '界', 'ddd', 'eee', 'fff'])
    } finally {
      stream.close()
    }
  })

  it('dispatches the deferred resync when a JSON error consumes the manual snapshot', async () => {
    const { data, snapshots, stream } = await subscribeClient()
    server.holdNextManualSnapshot = true
    const manualSnapshot = stream.serializeBuffer({ scrollbackRows: 100 })
    await Promise.resolve()

    server.output('aaa')
    server.dropNextOutput = true
    server.output('bbb')
    server.output('ccc')

    subscriptionCallbacks.onResponse({
      ok: true,
      result: { type: 'error', streamId: stream.streamId, message: 'stream failed' }
    })
    await expect(manualSnapshot).rejects.toThrow('stream failed')

    expect(snapshots).toEqual(['INITIAL', '\x1b[?2026l\x1b[2J\x1b[3J\x1b[HRECOVERED'])

    server.output('ddd')
    expect(data).toEqual(['aaa', 'ddd'])
  })

  it('retries a recovery whose end was dropped without waiting for more output', async () => {
    vi.useFakeTimers()
    try {
      const { data, snapshots } = await subscribeClient()
      server.dropNextRecoverySnapshotEnd = true

      server.output('aaa')
      server.dropNextOutput = true
      server.output('bbb')
      server.output('ccc')
      server.output('ddd')
      await vi.advanceTimersByTimeAsync(10_000)

      // #18488: the timeout itself retries; an idle pane still heals.
      await vi.advanceTimersByTimeAsync(500)

      expect(snapshots).toEqual(['INITIAL', '\x1b[?2026l\x1b[2J\x1b[3J\x1b[HRECOVERED'])

      server.output('eee')
      expect(data).toEqual(['aaa', 'ddd', 'eee'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not re-request a recovery that is still streaming on a slow link', async () => {
    vi.useFakeTimers()
    try {
      const { data, snapshots } = await subscribeClient()
      server.streamNextRecoverySnapshot = true

      server.output('aaa')
      server.dropNextOutput = true
      server.output('bbb')
      server.output('ccc')
      await vi.advanceTimersByTimeAsync(6_000)
      server.streamRecoveryChunk('SLOW-')
      await vi.advanceTimersByTimeAsync(6_000)
      server.streamRecoveryChunk('RECOVERY')
      await vi.advanceTimersByTimeAsync(6_000)
      server.endStreamedRecovery()
      await vi.advanceTimersByTimeAsync(10_000)

      expect(snapshots).toEqual(['INITIAL', '\x1b[?2026l\x1b[2J\x1b[3J\x1b[HSLOW-RECOVERY'])
      server.output('ddd')
      expect(data).toEqual(['aaa', 'ddd'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns snapshot: null when a requested snapshot reports no-serializable-buffer', async () => {
    const { stream } = await subscribeClient()
    try {
      server.unavailableNextManualSnapshot = true
      const outcome = await stream.serializeBufferOutcome?.({ scrollbackRows: 100 })
      expect(outcome).toEqual({
        availability: { kind: 'retry-worthy', cause: 'host-no-serializable-buffer' },
        snapshot: null
      })
    } finally {
      stream.close()
    }
  })

  it('flushes pending acks before tripping, rebaselines hidden/late timers, and still trips genuine stalls', async () => {
    vi.useFakeTimers()
    try {
      const stalls: string[] = []
      let visible = true
      const flushedWatchdog = createRemoteTerminalStreamWatchdog(
        (stall) => stalls.push(stall.reason),
        {
          beforeDeliveryTimeout: () => flushedWatchdog.recordOutputAcknowledged(10),
          isDocumentVisible: () => visible
        }
      )
      flushedWatchdog.beginOutputDelivery(10)()
      await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_DELIVERY_STALL_TIMEOUT_MS)
      expect(stalls).toEqual([])
      flushedWatchdog.dispose()

      visible = false
      const hiddenWatchdog = createRemoteTerminalStreamWatchdog(
        (stall) => stalls.push(stall.reason),
        { isDocumentVisible: () => visible }
      )
      hiddenWatchdog.beginOutputDelivery(10)()
      await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_DELIVERY_STALL_TIMEOUT_MS)
      expect(stalls).toEqual([])

      visible = true
      vi.setSystemTime(Date.now() + REMOTE_TERMINAL_DELIVERY_STALL_TIMEOUT_MS + 10_000)
      await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_DELIVERY_STALL_TIMEOUT_MS)
      expect(stalls).toEqual([])

      await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_DELIVERY_STALL_TIMEOUT_MS)
      expect(stalls).toEqual(['delivery-credit-timeout'])
      hiddenWatchdog.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('defers missing history without looping resync when droppedScrollbackAnsi is true', async () => {
    const client = await subscribeClient()
    try {
      server.output('aaa')
      server.dropNextOutput = true
      server.output('bbb')
      server.pushRecoverySnapshot({ droppedScrollbackAnsi: true, data: 'ALT-ONLY' })
      expect(client.snapshots).toContain('\x1b[?2026l\x1b[2J\x1b[3J\x1b[HALT-ONLY')
      expect(client.gapRecoveries).toBe(0)
      expect(server.snapshotRequests).toEqual([])

      server.output('ccc')
      expect(server.snapshotRequests).toEqual([])

      server.dropNextManualSnapshotScrollback = true
      const outcome = await client.stream.serializeBufferOutcome({ scrollbackRows: 100 })
      expect(outcome.availability).toEqual({ kind: 'snapshot' })
      expect(outcome.snapshot?.droppedScrollbackAnsi).toBe(true)
      expect(outcome.snapshot?.carriesNormalBuffer).toBe(false)

      server.output('\x1b[?1049l')
      expect(server.snapshotRequests).toHaveLength(2)
      expect(typeof server.snapshotRequests[0]).toBe('number')
      expect(server.snapshotRequests[1]).toBeUndefined()
      expect(client.gapRecoveries).toBe(1)
      expect(client.snapshots).toContain('\x1b[?2026l\x1b[2J\x1b[3J\x1b[HRECOVERED')
    } finally {
      client.stream.close()
    }
  })

  it('recovers deferred history when an alternate-screen exit is split across frames', async () => {
    const client = await subscribeClient()
    try {
      server.output('aaa')
      server.dropNextOutput = true
      server.output('bbb')
      server.pushRecoverySnapshot({ droppedScrollbackAnsi: true, data: 'ALT-ONLY' })
      expect(client.gapRecoveries).toBe(0)
      expect(server.snapshotRequests).toEqual([])

      server.output('\x1b[?1049')
      server.output('')
      expect(server.snapshotRequests).toEqual([])
      expect(client.gapRecoveries).toBe(0)

      server.output('l')
      expect(server.snapshotRequests).toEqual([undefined])
      expect(client.gapRecoveries).toBe(1)
      expect(client.snapshots).toContain('\x1b[?2026l\x1b[2J\x1b[3J\x1b[HRECOVERED')
    } finally {
      client.stream.close()
    }
  })

  it('paints an image the host pushed instead of taking it as the answer to a repaint', async () => {
    const { snapshots, stream } = await subscribeClient()
    server.output('aaa')
    server.holdNextManualSnapshot = true
    const asked = stream.serializeBufferOutcome!({ scrollbackRows: 100, repaintsPane: true })
    await Promise.resolve()
    server.pushRecovery()
    server.flushHeldManualSnapshot()

    expect((await asked).snapshot?.data).toBe('MANUAL')
    expect(snapshots.at(-1)).toContain('PUSHED')
  })
})
