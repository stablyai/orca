import type { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { OrchestrationReaderClient } from './orchestration-reader-client'
import type { OrchestrationReaderRequest } from './orchestration-reader-protocol'

/** A reader thread that answers, or hangs inside a native call and so cannot exit when terminated. */
class FakeReaderThread {
  private readonly listeners = new Map<string, Set<(arg?: unknown) => void>>()
  private stuckExit: (() => void) | null = null

  constructor(private readonly stuck: boolean) {}

  on(event: string, listener: (arg?: unknown) => void): this {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
    return this
  }

  off(event: string, listener: (arg?: unknown) => void): this {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  removeAllListeners(): void {
    this.listeners.clear()
  }

  unref(): void {}

  terminate(): Promise<number> {
    if (!this.stuck) {
      setImmediate(() => this.emit('exit', 1))
      return Promise.resolve(1)
    }
    return new Promise((resolve) => {
      this.stuckExit = () => {
        this.emit('exit', 1)
        resolve(1)
      }
    })
  }

  /** The native call returns, so the terminated thread finally exits. */
  finishExit(): void {
    this.stuckExit?.()
  }

  postMessage(request: OrchestrationReaderRequest): void {
    if (this.stuck) {
      return
    }
    setImmediate(() =>
      this.emit('message', {
        id: request.id,
        ok: true,
        value: { kind: 'empty', read: request.read }
      })
    )
  }

  private emit(event: string, arg: unknown): void {
    for (const listener of Array.from(this.listeners.get(event) ?? [])) {
      listener(arg)
    }
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client only asks a connection for its file.
const fileBacked = {
  db: { prepare: () => ({ all: () => [{ name: 'main', file: '/tmp/orchestration.db' }] }) }
} as unknown as OrchestrationDbConnection

function listPage(client: OrchestrationReaderClient): Promise<unknown> {
  return client.read(fileBacked, 'workerTerminalListPage', {
    mode: 'unpaged',
    terminalState: 'active',
    maxSnapshotRows: 100
  })
}

describe('OrchestrationReaderClient with a reader thread that cannot exit', () => {
  it('keeps listing on a fresh thread; a second stuck thread refuses until one exits', async () => {
    const threads: FakeReaderThread[] = []
    const stuckPlan = [true, true, false]
    const client = new OrchestrationReaderClient(() => {
      const thread = new FakeReaderThread(stuckPlan[threads.length] ?? false)
      threads.push(thread)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeReaderThread implements every Worker member the host touches.
      return thread as unknown as Worker
    }, 20)
    try {
      // The first read hangs in SQLite and times out; its thread is still exiting.
      await expect(listPage(client)).rejects.toThrow('timed out after 20ms')
      // Before: "orchestration read failed: previous worker still exiting". Now a fresh thread reads.
      await expect(listPage(client)).rejects.toThrow('timed out after 20ms')
      expect(threads).toHaveLength(2)
      // Two threads stuck: the allowance is spent, so reads refuse instead of piling up threads.
      await expect(listPage(client)).rejects.toThrow(
        'orchestration read failed: previous worker still exiting'
      )
      expect(threads).toHaveLength(2)
      // Once either stuck read returns, listing works again.
      threads[0].finishExit()
      await new Promise((resolve) => setImmediate(resolve))
      await expect(listPage(client)).resolves.toMatchObject({ kind: 'empty' })
      expect(threads).toHaveLength(3)
    } finally {
      threads[1]?.finishExit()
      await client.close()
    }
  })
})
