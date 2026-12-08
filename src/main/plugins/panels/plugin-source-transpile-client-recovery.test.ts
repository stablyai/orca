import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  createPluginSourceTranspileClient,
  type PluginSourceTranspileWorker
} from './plugin-source-transpile-client'
import type {
  PluginSourceTranspiled,
  PluginSourceTranspileRequest
} from './source-transpilation/plugin-source-transpile-protocol'

class FakeTranspileWorker extends EventEmitter {
  exited = false
  terminated = 0
  throwOnPost: Error | null = null

  unref(): void {}

  async terminate(): Promise<number> {
    this.terminated += 1
    this.exited = true
    return 1
  }

  postMessage(request: PluginSourceTranspileRequest): void {
    if (this.throwOnPost) {
      throw this.throwOnPost
    }
    if (this.exited) {
      return
    }
    setImmediate(() => {
      if (!this.exited) {
        const result: PluginSourceTranspiled = {
          ok: true,
          code: `transpiled:${request.relativePath}`,
          mappings: '',
          imports: []
        }
        this.emit('message', { id: request.id, result })
      }
    })
  }
}

function asTranspileWorker(worker: FakeTranspileWorker): PluginSourceTranspileWorker {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeTranspileWorker implements every PluginSourceTranspileWorker method (on/off/unref/terminate/postMessage).
  return worker as unknown as PluginSourceTranspileWorker
}

describe('createPluginSourceTranspileClient worker recovery', () => {
  it('discards a warm worker that exits while idle so the next transpile spawns a fresh one', async () => {
    const workers: FakeTranspileWorker[] = []
    const transpile = createPluginSourceTranspileClient({
      createWorker: () => {
        const created = new FakeTranspileWorker()
        workers.push(created)
        setImmediate(() => created.emit('message', { ready: true }))
        return asTranspileWorker(created)
      },
      budgetMs: 100,
      idleTeardownMs: 60_000
    })

    const first = await transpile('a.ts', 'export const a = 1')
    expect(first.ok).toBe(true)
    expect(workers).toHaveLength(1)

    workers[0]!.exited = true
    workers[0]!.emit('exit', 1)

    const second = await transpile('b.ts', 'export const b = 2')
    expect(second).toEqual({
      ok: true,
      code: 'transpiled:b.ts',
      mappings: '',
      imports: []
    })
    expect(workers).toHaveLength(2)
  })

  it('handles an idle worker error without throwing uncaught and replaces the worker', async () => {
    const workers: FakeTranspileWorker[] = []
    const transpile = createPluginSourceTranspileClient({
      createWorker: () => {
        const created = new FakeTranspileWorker()
        workers.push(created)
        setImmediate(() => created.emit('message', { ready: true }))
        return asTranspileWorker(created)
      },
      budgetMs: 100,
      idleTeardownMs: 60_000
    })

    expect((await transpile('a.ts', 'export const a = 1')).ok).toBe(true)

    expect(() => workers[0]!.emit('error', new Error('idle worker crash'))).not.toThrow()
    expect(workers[0]!.terminated).toBe(1)

    const second = await transpile('b.ts', 'export const b = 2')
    expect(second).toEqual({
      ok: true,
      code: 'transpiled:b.ts',
      mappings: '',
      imports: []
    })
    expect(workers).toHaveLength(2)
  })

  it('settles synchronously throwing postMessage as a transient failure without poisoning the queue', async () => {
    const workers: FakeTranspileWorker[] = []
    const transpile = createPluginSourceTranspileClient({
      createWorker: () => {
        const created = new FakeTranspileWorker()
        workers.push(created)
        setImmediate(() => created.emit('message', { ready: true }))
        return asTranspileWorker(created)
      },
      budgetMs: 100,
      idleTeardownMs: 60_000
    })

    expect((await transpile('a.ts', 'export const a = 1')).ok).toBe(true)

    workers[0]!.throwOnPost = new Error('channel closed')
    const failed = await transpile('boom.ts', 'export const boom = 1')
    expect(failed).toEqual({
      ok: false,
      message: 'the transpiler stopped: channel closed',
      transient: true
    })
    expect(workers[0]!.terminated).toBe(1)

    const recovered = await transpile('after.ts', 'export const ok = 1')
    expect(recovered).toEqual({
      ok: true,
      code: 'transpiled:after.ts',
      mappings: '',
      imports: []
    })
    expect(workers).toHaveLength(2)
  })
})
