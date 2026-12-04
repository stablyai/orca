import { Worker } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { setHookIngressSpawner, startHostedHookIngress } from './hosted-hook-ingress'
import type { HookHttpResponse } from './hook-http-request'
import type { HookIngressOutput } from './hook-ingress-protocol'

it('releases a permission reply whose host never reports socket closure', async () => {
  vi.useFakeTimers()
  const worker = new Worker('require("node:worker_threads").parentPort.on("message", () => {})', {
    eval: true
  })
  setHookIngressSpawner(() => worker)
  const response = Promise.withResolvers<HookHttpResponse>()
  const ingress = startHostedHookIngress({
    token: 'test',
    generation: 0,
    onRequest: async (_request, reply) => response.resolve(reply),
    onTruncated: () => {},
    onLost: () => {}
  })!
  try {
    worker.emit('message', { type: 'listening', port: 1 })
    await ingress.port
    worker.emit('message', {
      type: 'request',
      id: 1,
      request: { pathname: '/hook/claude', headers: {}, body: {}, statusGeneration: 0 }
    })
    const reply = await response.promise
    const closed = vi.fn()
    reply.onClose(closed)
    const delivery = reply.end(200, '{}', true)
    await vi.advanceTimersByTimeAsync(130_001)
    // A late close from the host cannot change the result or end the hold a second time.
    worker.emit('message', { type: 'closed', id: 1, delivered: true })
    await expect(delivery).resolves.toBe(false)
    expect(closed.mock.calls).toEqual([[false]])
  } finally {
    ingress.close()
    setHookIngressSpawner(undefined)
    vi.useRealTimers()
    await worker.terminate()
  }
})

it('accepts the previous status stamp during handoff and retires a host that misses acknowledgement', async () => {
  vi.useFakeTimers()
  const worker = new Worker('require("node:worker_threads").parentPort.on("message", () => {})', {
    eval: true
  })
  setHookIngressSpawner(() => worker)
  const received: number[] = []
  const lost = Promise.withResolvers<Error>()
  const ingress = startHostedHookIngress({
    token: 'test',
    generation: 7,
    onRequest: async ({ statusGeneration }, response) => {
      received.push(statusGeneration)
      await response.end(204)
    },
    onTruncated: () => {},
    onLost: lost.resolve
  })!
  const deliver = (message: HookIngressOutput) => worker.emit('message', message)
  const request = (id: number, statusGeneration: number) =>
    deliver({
      type: 'request',
      id,
      request: { pathname: '/hook/claude', headers: {}, body: {}, statusGeneration }
    })
  try {
    deliver({ type: 'listening', port: 1 })
    await ingress.port
    ingress.setStatusGeneration?.(8)
    request(1, 7)
    request(2, 6)
    ingress.setStatusGeneration?.(9)
    deliver({ type: 'generationApplied', generation: 8 })
    request(3, 8)
    deliver({ type: 'generationApplied', generation: 9 })
    request(4, 8)
    request(5, 9)
    expect(received).toEqual([8, 6, 9, 8, 9])
    await vi.advanceTimersByTimeAsync(130_001)
    expect(ingress.listening).toBe(true)

    ingress.setStatusGeneration?.(10)
    await vi.advanceTimersByTimeAsync(132_001)
    await expect(lost.promise).resolves.toMatchObject({
      message: 'Hook ingress did not apply the status generation'
    })
    expect(ingress.listening).toBe(false)
  } finally {
    ingress.close()
    setHookIngressSpawner(undefined)
    vi.useRealTimers()
    await worker.terminate()
  }
})
