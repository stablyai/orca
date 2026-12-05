import { EventEmitter } from 'node:events'
import { serialize } from 'node:v8'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostedWorker } from './hosted-worker'
import type {
  UtilityWorkerPort,
  UtilityWorkerPortEvent,
  UtilityWorkerPortRequest
} from './utility-worker-host-protocol'

const spawnedWorkers: {
  source: string | URL
  options: Record<string, unknown>
  worker: FakeNodeWorker
}[] = []

class FakeNodeWorker extends EventEmitter {
  posted: unknown[] = []
  terminated = 0
  terminateResolver?: () => void
  hangTerminate = false

  postMessage(message: unknown): void {
    this.posted.push(message)
  }

  terminate(): Promise<number> {
    this.terminated += 1
    if (this.hangTerminate) {
      return new Promise<number>((resolve) => {
        this.terminateResolver = () => resolve(0)
      })
    }
    queueMicrotask(() => this.emit('exit', 0))
    return Promise.resolve(0)
  }
}

vi.mock('../worker-threads/worker-thread-spawn', () => ({
  spawnWorkerThread: vi.fn((source: string | URL, options: Record<string, unknown>) => {
    const worker = new FakeNodeWorker()
    spawnedWorkers.push({ source, options, worker })
    return worker
  })
}))

import { createUtilityWorkerRelay } from './utility-worker-relay'

class LinkedPort<Incoming, Outgoing> extends EventEmitter implements UtilityWorkerPort<Incoming> {
  peer?: LinkedPort<Outgoing, Incoming>
  closed = false

  postMessage(message: unknown): void {
    if (this.closed) {
      return
    }
    queueMicrotask(() => {
      if (!this.peer || this.peer.closed) {
        return
      }
      this.peer.emit('message', { data: message })
    })
  }

  start(): void {}

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.emit('close')
    this.peer?.close()
  }
}

function makePortPair(): [
  LinkedPort<UtilityWorkerPortRequest, UtilityWorkerPortEvent>,
  LinkedPort<UtilityWorkerPortEvent, UtilityWorkerPortRequest>
] {
  const relaySide = new LinkedPort<UtilityWorkerPortRequest, UtilityWorkerPortEvent>()
  const clientSide = new LinkedPort<UtilityWorkerPortEvent, UtilityWorkerPortRequest>()
  relaySide.peer = clientSide
  clientSide.peer = relaySide
  return [relaySide, clientSide]
}

afterEach(() => {
  spawnedWorkers.length = 0
  vi.useRealTimers()
})

describe('createUtilityWorkerRelay', () => {
  it('relays serialized replies under a credit budget, applies heap limits, and releases budget on ack', async () => {
    const relay = createUtilityWorkerRelay({ budgetBytes: 4096, maxOldGenerationSizeMb: 256 })
    const [relayPort, clientPort] = makePortPair()
    const acked: number[] = []
    const worker = new HostedWorker(
      1,
      { filename: '/tmp/catalog-worker.js', name: 'orca-worktree-catalog' },
      clientPort,
      'test-host',
      {
        startFailed: () => {},
        portLost: () => {},
        outOfMemory: () => {},
        exited: () => {},
        ack: (seq) => {
          acked.push(seq)
          relay.ack(seq)
        }
      }
    )

    relay.host(
      {
        type: 'spawn',
        id: 1,
        filename: '/tmp/catalog-worker.js',
        name: 'orca-worktree-catalog'
      },
      relayPort
    )

    expect(spawnedWorkers).toHaveLength(1)
    expect(spawnedWorkers[0].options.resourceLimits).toEqual({ maxOldGenerationSizeMb: 256 })
    const nodeWorker = spawnedWorkers[0].worker

    const replies: unknown[] = []
    const releases: (() => void)[] = []
    const errors: Error[] = []
    worker.on('error', (error: Error) => errors.push(error))
    worker.on('message', (msg: unknown, release?: () => void) => {
      replies.push(msg)
      if (release) {
        releases.push(release)
      }
    })

    // First reply is sent immediately; two large replies beyond 4096 bytes wait for ack.
    nodeWorker.emit('message', 'orca-hosted-worker-loaded')
    nodeWorker.emit('message', serialize({ echo: 'first', pad: 'x'.repeat(3000) }))
    nodeWorker.emit('message', serialize({ echo: 'second', pad: 'y'.repeat(3000) }))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(replies).toEqual([{ echo: 'first', pad: 'x'.repeat(3000) }])
    expect(worker.unreleasedBytes).toBeGreaterThan(3000)

    releases[0]()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(replies).toEqual([
      { echo: 'first', pad: 'x'.repeat(3000) },
      { echo: 'second', pad: 'y'.repeat(3000) }
    ])
    releases[1]()
    expect(acked).toEqual([1, 2])
    expect(worker.unreleasedBytes).toBe(0)

    // Closing the consumer port terminates the underlying worker thread.
    clientPort.close()
    expect(nodeWorker.terminated).toBe(1)
    expect(errors).toHaveLength(1)

    await relay.stopAll(2_000)
    expect(relay.workers.size).toBe(0)
  })

  it('bounds stopAll by timeout on a missed terminate settlement and rejects late spawns', async () => {
    vi.useFakeTimers()
    const relay = createUtilityWorkerRelay()
    const [relayPort, clientPort] = makePortPair()
    relay.host(
      {
        type: 'spawn',
        id: 1,
        filename: '/tmp/catalog-worker.js',
        name: 'orca-worktree-catalog'
      },
      relayPort
    )
    spawnedWorkers[0].worker.hangTerminate = true

    let settled = false
    const stopping = relay.stopAll(500).then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(499)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await stopping
    expect(settled).toBe(true)
    expect(spawnedWorkers[0].worker.terminated).toBe(1)
    expect(clientPort.closed).toBe(true)

    const [lateRelayPort, lateClientPort] = makePortPair()
    const events: UtilityWorkerPortEvent[] = []
    lateClientPort.on('message', ({ data }: { data: UtilityWorkerPortEvent }) => events.push(data))
    relay.host(
      { type: 'spawn', id: 2, filename: '/nonexistent.js', name: 'orca-worktree-catalog' },
      lateRelayPort
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(events.map((event) => event.type)).toEqual(['error', 'exit'])
    expect(spawnedWorkers).toHaveLength(1)
  })
})
