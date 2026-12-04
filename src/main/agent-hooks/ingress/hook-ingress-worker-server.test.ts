import { once } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { expect, it } from 'vitest'
import type { HookIngressInput, HookIngressOutput } from './hook-ingress-protocol'
import { serveHookIngress } from './hook-ingress-worker-server'

it('publishes a bound port that accepts hooks through shutdown', async () => {
  const { port1, port2 } = new MessageChannel()
  const stopped = once(port1, 'close')
  const listening = once(port1, 'message', { signal: AbortSignal.timeout(2_000) })
  serveHookIngress(port2, { token: 'test', generation: 0 })
  try {
    const [ready] = (await listening) as [HookIngressOutput]
    expect(ready.type).toBe('listening')
    if (ready.type !== 'listening') {
      throw new Error('Hook worker did not bind')
    }
    port1.on('message', (event: HookIngressOutput) => {
      if (event.type === 'request') {
        port1.postMessage({
          type: 'reply',
          id: event.id,
          reply: { status: 204 },
          confirm: false
        } satisfies HookIngressInput)
      }
    })
    const response = await fetch(`http://127.0.0.1:${ready.port}/hook/claude`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-orca-agent-hook-token': 'test',
        connection: 'close'
      },
      body: '{}',
      signal: AbortSignal.timeout(2_000)
    })
    expect(response.status).toBe(204)
    port1.postMessage({ type: 'shutdown' } satisfies HookIngressInput)
    await Promise.race([stopped, once(port2, 'close', { signal: AbortSignal.timeout(2_000) })])
  } finally {
    port1.postMessage({ type: 'shutdown' } satisfies HookIngressInput)
    port1.close()
    port2.close()
  }
})
