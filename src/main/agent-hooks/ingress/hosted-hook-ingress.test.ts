import { EventEmitter } from 'node:events'
import type { Worker } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { setHookIngressSpawner, startHostedHookIngress } from './hosted-hook-ingress'
import type { HookHttpResponse } from './hook-http-request'

it('releases a permission reply whose host never reports socket closure', async () => {
  vi.useFakeTimers()
  const worker = Object.assign(new EventEmitter(), {
    postMessage: () => {},
    terminate: () => Promise.resolve(0)
  })
  setHookIngressSpawner(() => worker as unknown as Worker)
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
    const release = vi.fn()
    worker.emit(
      'message',
      {
        type: 'request',
        id: 1,
        request: { pathname: '/hook/claude', headers: {}, body: {}, statusGeneration: 0 }
      },
      release
    )
    const reply = await response.promise
    const closed = vi.fn()
    reply.onClose(closed)
    const delivery = reply.end({ status: 200, json: '{}' }, true)
    await Promise.resolve()
    await Promise.resolve()
    expect(release).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(130_001)
    // A late close from the host cannot change the result or end the hold a second time.
    worker.emit('message', { type: 'closed', id: 1, delivered: true })
    await expect(delivery).resolves.toBe(false)
    expect(closed.mock.calls).toEqual([[false]])
  } finally {
    ingress.close()
    setHookIngressSpawner(undefined)
    vi.useRealTimers()
  }
})
