import { once } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { expect, it } from 'vitest'
import type { HookIngressInput, HookIngressOutput } from './hook-ingress-protocol'
import { serveHookIngress } from './hook-ingress-worker-server'

type FixtureBody = {
  hook_event_name?: string
  tool_name?: string
  payload?: string | { toolCalls: { name: string }[] }
  paneKey?: string
  last_assistant_message?: string
}

it('publishes a bound port that accepts hooks through shutdown', async () => {
  const { port1, port2 } = new MessageChannel()
  const stopped = once(port1, 'close')
  const listening = once(port1, 'message', { signal: AbortSignal.timeout(2_000) })
  serveHookIngress(port2, { token: 'test', generation: 0 })
  try {
    const [ready]: HookIngressOutput[] = await listening
    expect(ready.type).toBe('listening')
    if (ready.type !== 'listening') {
      throw new Error('Hook worker did not bind')
    }
    port1.on('message', (event: HookIngressOutput) => {
      if (event.type === 'request') {
        port1.postMessage({
          type: 'reply',
          id: event.id,
          args: [204, undefined, false, true]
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
    expect(response.headers.get('x-orca-tool-hooks')).toBe('1')
    port1.postMessage({ type: 'shutdown' } satisfies HookIngressInput)
    await Promise.race([stopped, once(port2, 'close', { signal: AbortSignal.timeout(2_000) })])
  } finally {
    port1.postMessage({ type: 'shutdown' } satisfies HookIngressInput)
    port1.close()
    port2.close()
  }
})

it('does not relay a stalled consumer’s backlog and preserves its final statuses', async () => {
  const { port1, port2 } = new MessageChannel()
  const send = (message: HookIngressInput) => port1.postMessage(message)
  const listening = once(port1, 'message', { signal: AbortSignal.timeout(2_000) })
  serveHookIngress(port2, { token: 'test', generation: 0 })
  const requests: Extract<HookIngressOutput, { type: 'request' }>[] = []
  const open: Promise<Response>[] = []
  let droppedTools = 0
  let draining = false
  const acknowledge = (id: number) => {
    send({ type: 'reply', id, args: [204] })
    send({ type: 'handled', id })
  }
  try {
    const [ready]: HookIngressOutput[] = await listening
    if (ready.type !== 'listening') {
      throw new Error('Hook ingress did not listen')
    }
    const post = (body: FixtureBody, pathname = '/hook/claude') =>
      fetch(`http://127.0.0.1:${ready.port}${pathname}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-orca-agent-hook-token': 'test',
          connection: 'close'
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8_000)
      })
    const requestArrived = () => once(port1, 'message', { signal: AbortSignal.timeout(2_000) })
    port1.on('message', (event: HookIngressOutput) => {
      if (event.type === 'request') {
        requests.push(event)
        if (draining) {
          acknowledge(event.id)
        }
      } else if (event.type === 'diagnostics') {
        droppedTools += event.droppedTools
        if (draining) {
          send({ type: 'diagnosticsReceived' })
        }
      }
    })
    for (let i = 0; i < 8; i++) {
      const arrived = requestArrived()
      open.push(post({ hook_event_name: 'UserPromptSubmit' }))
      await arrived
    }
    const tools = Array.from({ length: 20 }, (_, index) =>
      index < 10
        ? post({ hook_event_name: 'PostToolUse', tool_name: 'Bash' })
        : post({ payload: { toolCalls: [{ name: 'Bash' }] } }, '/hook/copilot')
    )
    open.push(...tools)
    await expect(Promise.race(tools)).resolves.toMatchObject({ status: 503 })
    const status = (revision: string) =>
      post(
        {
          paneKey: 'pane',
          payload: JSON.stringify({ session_id: 'session', model: { id: revision } })
        },
        '/statusline/claude'
      )
    const old = status('old')
    open.push(old)
    await new Promise((resolve) => setTimeout(resolve, 40))
    open.push(status('new'))
    await expect(old).resolves.toMatchObject({ status: 204 })
    open.push(post({ hook_event_name: 'Stop', last_assistant_message: 'final' }))
    expect(requests).toHaveLength(8)
    draining = true
    send({ type: 'diagnosticsReceived' })
    requests.forEach(({ id }) => acknowledge(id))
    const replies = await Promise.all(open)
    expect(replies.filter((reply) => reply.status === 503)).toHaveLength(12)
    expect(droppedTools).toBe(12)
    const snapshots = requests.filter(({ request }) => request.pathname === '/statusline/claude')
    expect(snapshots.map(({ request }) => request.body)).toEqual([
      { paneKey: 'pane', payload: '{"session_id":"session","model":{"id":"new"}}' }
    ])
    expect(requests.at(-1)?.request.body).toEqual({
      hook_event_name: 'Stop',
      last_assistant_message: 'final'
    })
  } finally {
    const stopped = once(port1, 'close', { signal: AbortSignal.timeout(2_000) })
    send({ type: 'shutdown' })
    await stopped.finally(() => {
      port1.close()
      port2.close()
    })
    await Promise.allSettled(open)
  }
}, 12_000)
