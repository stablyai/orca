import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostedWorker } from './hosted-worker'
import type {
  UtilityWorkerPort,
  UtilityWorkerPortEvent,
  UtilityWorkerPortRequest
} from './utility-worker-host-protocol'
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

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('createUtilityWorkerRelay', () => {
  it('relays serialized replies under a credit budget and releases budget on ack', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-relay-test-'))
    tempDirs.push(dir)
    const entry = join(dir, 'echo-worker.cjs')
    writeFileSync(
      entry,
      `const { parentPort } = require('node:worker_threads')
parentPort.on('message', (msg) => {
  parentPort.postMessage({ echo: msg.value, pad: 'x'.repeat(msg.pad || 0) })
})`
    )

    const relay = createUtilityWorkerRelay({ budgetBytes: 4096, maxOldGenerationSizeMb: 128 })
    const [relayPort, clientPort] = makePortPair()
    const acked: number[] = []
    const worker = new HostedWorker(
      1,
      { filename: entry, name: 'orca-worktree-catalog' },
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

    relay.host({ type: 'spawn', id: 1, filename: entry, name: 'orca-worktree-catalog' }, relayPort)

    const replies: unknown[] = []
    const done = new Promise<void>((resolve) => {
      worker.on('message', (msg: unknown, release?: () => void) => {
        replies.push(msg)
        release?.()
        if (replies.length === 2) {
          resolve()
        }
      })
    })
    worker.postMessage({ value: 'first', pad: 3000 })
    worker.postMessage({ value: 'second', pad: 3000 })
    await done

    expect(replies).toEqual([
      { echo: 'first', pad: 'x'.repeat(3000) },
      { echo: 'second', pad: 'x'.repeat(3000) }
    ])
    expect(acked.length).toBeGreaterThanOrEqual(2)
    expect(worker.unreleasedBytes).toBe(0)

    await relay.stopAll(2_000)
    expect(relay.workers.size).toBe(0)
  })

  it('bounds stopAll by timeout on a missed terminate settlement and rejects late spawns', async () => {
    vi.useFakeTimers()
    try {
      const relay = createUtilityWorkerRelay()
      const stuckWorker = {
        terminate: vi.fn(() => new Promise<number>(() => {}))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects a stuck Worker whose terminate never settles
      relay.workers.set(99, stuckWorker as never)

      let settled = false
      const stopping = relay.stopAll(500).then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(499)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await stopping
      expect(settled).toBe(true)
      expect(stuckWorker.terminate).toHaveBeenCalledTimes(1)

      const [relayPort, clientPort] = makePortPair()
      const events: UtilityWorkerPortEvent[] = []
      clientPort.on('message', ({ data }: { data: UtilityWorkerPortEvent }) => events.push(data))
      relay.host(
        { type: 'spawn', id: 2, filename: '/nonexistent.cjs', name: 'orca-worktree-catalog' },
        relayPort
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(events.map((event) => event.type)).toEqual(['error', 'exit'])
      expect(relayPort.closed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
