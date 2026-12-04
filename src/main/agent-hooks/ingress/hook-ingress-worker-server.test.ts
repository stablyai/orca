import { once } from 'node:events'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { IncomingMessage, request } from 'node:http'
import { connect } from 'node:net'
import { MessageChannel } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  CLAUDE_PERMISSION_HOLD_BUDGET_MS,
  CLAUDE_PERMISSION_REQUEST_DECISION,
  type HookIngressInput,
  type HookIngressOutput
} from './hook-ingress-protocol'
import { serveHookIngress } from './hook-ingress-worker-server'

type FixtureBody = {
  hook_event_name?: string
  tool_name?: string
  payload?: string | { toolCalls: { name: string }[] }
  paneKey?: string
  last_assistant_message?: string
  toolCalls?: { name: string }[]
}

function afterBodiesRead(...markers: string[]): Promise<string[]> {
  const channel = 'http.server.request.start'
  const pending = new Set(markers)
  const received: string[] = []
  const complete = Promise.withResolvers<string[]>()
  const signal = AbortSignal.timeout(2_000)
  const observe = (message: unknown) => {
    if (isRecord(message) && message.request instanceof IncomingMessage) {
      const marker = message.request.headers['x-fixture-order']
      if (typeof marker === 'string' && pending.has(marker)) {
        message.request.once('end', () => {
          received.push(marker)
          pending.delete(marker)
          if (pending.size === 0) {
            // Continue after the listener's read promise has admitted the final body.
            setImmediate(() => complete.resolve(received))
          }
        })
      }
    }
  }
  subscribe(channel, observe)
  signal.addEventListener('abort', () => complete.reject(signal.reason), { once: true })
  return complete.promise.finally(() => unsubscribe(channel, observe))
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
    const post = (body: FixtureBody, pathname = '/hook/claude', headers?: Record<string, string>) =>
      fetch(`http://127.0.0.1:${ready.port}${pathname}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-orca-agent-hook-token': 'test',
          connection: 'close',
          ...headers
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
    const toolMarkers = Array.from({ length: 20 }, (_, index) => `tool-${index}`)
    const toolsReceived = afterBodiesRead(...toolMarkers)
    const tools = toolMarkers.map((marker, index) => {
      const headers = { 'x-fixture-order': marker }
      if (index < 9) {
        return post({ payload: { toolCalls: [{ name: 'Bash' }] } }, '/hook/copilot', headers)
      }
      return post({ toolCalls: [{ name: 'Bash' }] }, '/hook/copilot', {
        ...headers,
        'x-orca-pane-key': 'pane'
      })
    })
    open.push(...tools)
    expect((await toolsReceived).sort()).toEqual([...toolMarkers].sort())
    const blockedAgents = ['agent-a', 'agent-b', 'agent-c']
    const decisionsReceived = afterBodiesRead(...blockedAgents)
    // Each managed sender waits for its answer before starting another decision.
    const decisions = blockedAgents.map((agent) =>
      post({ hook_event_name: 'PreToolUse', tool_name: 'Bash' }, '/hook/claude', {
        'x-orca-hook-decision': 'claude-pre-tool-use-v1',
        'x-fixture-order': agent
      })
    )
    open.push(...decisions)
    expect((await decisionsReceived).sort()).toEqual(blockedAgents)
    const status = (revision: string) =>
      post(
        {
          paneKey: 'pane',
          payload: JSON.stringify({ session_id: 'session', model: { id: revision } })
        },
        '/statusline/claude',
        { 'x-fixture-order': revision }
      )
    const oldAdmitted = afterBodiesRead('old')
    const old = status('old')
    open.push(old)
    await oldAdmitted
    open.push(status('new'))
    await expect(old).resolves.toMatchObject({ status: 204 })
    open.push(post({ hook_event_name: 'Stop', last_assistant_message: 'final' }))
    expect(requests).toHaveLength(8)
    draining = true
    send({ type: 'diagnosticsReceived' })
    requests.forEach(({ id }) => acknowledge(id))
    const replies = await Promise.all(open)
    expect(replies.filter((reply) => reply.status === 503)).toHaveLength(12)
    expect((await Promise.all(decisions)).map(({ status }) => status)).toEqual([204, 204, 204])
    expect(
      requests
        .flatMap(({ request }) =>
          request.headers['x-orca-hook-decision'] ? [request.headers['x-fixture-order']] : []
        )
        .sort()
    ).toEqual(blockedAgents)
    await vi.waitFor(() => expect(droppedTools).toBe(12))
    const snapshots = requests.filter(({ request }) => request.pathname === '/statusline/claude')
    expect(snapshots.map(({ request }) => request.body)).toEqual([
      { paneKey: 'pane', payload: '{"session_id":"session","model":{"id":"new"}}' }
    ])
    expect(requests.map(({ request }) => request.body)).toContainEqual({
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
})

it('answers a permission hook before the sender deadline even after waiting for credit', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { port1, port2 } = new MessageChannel()
  const send = (message: HookIngressInput) => port1.postMessage(message)
  const next = async (): Promise<HookIngressOutput> => {
    const [event]: HookIngressOutput[] = await once(port1, 'message', {
      signal: AbortSignal.timeout(2_000)
    })
    return event
  }
  const listening = next()
  const server = serveHookIngress(port2, { token: 'test', generation: 0 })
  type Reply = { status: number | undefined; body: string }
  const open: Promise<Reply>[] = []
  const abort = new AbortController()
  try {
    const ready = await listening
    if (ready.type !== 'listening') {
      throw new Error('Hook worker did not bind')
    }
    const post = (permission: boolean) =>
      new Promise<Reply>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: ready.port,
            path: '/hook/claude',
            method: 'POST',
            agent: false,
            headers: {
              'content-type': 'application/json',
              'x-orca-agent-hook-token': 'test',
              ...(permission
                ? {
                    'x-orca-hook-decision': CLAUDE_PERMISSION_REQUEST_DECISION,
                    'x-fixture-order': 'permission'
                  }
                : {})
            },
            signal: abort.signal
          },
          (response) => {
            let body = ''
            response.setEncoding('utf8')
            response.on('data', (chunk: string) => {
              body += chunk
            })
            response.once('end', () => resolve({ status: response.statusCode, body }))
            response.once('error', reject)
          }
        )
        req.once('error', reject)
        req.end(
          JSON.stringify({
            hook_event_name: permission ? 'PermissionRequest' : 'UserPromptSubmit'
          })
        )
      })
    const occupied: number[] = []
    for (let index = 0; index < 8; index++) {
      const arrived = next()
      open.push(post(false))
      const event = await arrived
      if (event.type !== 'request') {
        throw new Error('Expected an occupied relay slot')
      }
      occupied.push(event.id)
    }
    const admitted = afterBodiesRead('permission')
    const permission = post(true)
    open.push(permission)
    await admitted
    vi.advanceTimersByTime(10_000)
    const dispatched = next()
    for (const id of occupied) {
      send({ type: 'reply', id, args: [204] })
      send({ type: 'handled', id })
    }
    const event = await dispatched
    if (event.type !== 'request') {
      throw new Error('Permission request did not receive relay credit')
    }
    send({ type: 'handled', id: event.id })
    await Promise.all(open.slice(0, -1))
    const expired = next()
    vi.advanceTimersByTime(CLAUDE_PERMISSION_HOLD_BUDGET_MS - 10_000)
    expect(await expired).toEqual({ type: 'closed', id: event.id, delivered: false })
    await expect(permission).resolves.toEqual({ status: 200, body: '{}' })
  } finally {
    const settled = Promise.allSettled(open)
    abort.abort()
    server.close()
    server.closeAllConnections()
    await settled
    port1.close()
    port2.close()
    vi.useRealTimers()
  }
})

it('reports a separate truncation count for each source while diagnostics are unacknowledged', async () => {
  const { port1, port2 } = new MessageChannel()
  const next = async (): Promise<HookIngressOutput> => {
    const [event]: HookIngressOutput[] = await once(port1, 'message', {
      signal: AbortSignal.timeout(2_000)
    })
    return event
  }
  const listening = next()
  serveHookIngress(port2, { token: 'test', generation: 0 })
  try {
    const ready = await listening
    if (ready.type !== 'listening') {
      throw new Error('Hook worker did not bind')
    }
    const truncate = async (pathname: string) => {
      const socket = connect(ready.port, '127.0.0.1')
      const closed = once(socket, 'close', { signal: AbortSignal.timeout(2_000) })
      try {
        socket.resume()
        socket.end(
          `POST ${pathname} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 20\r\nX-Orca-Agent-Hook-Token: test\r\n\r\n{`
        )
        await closed
      } finally {
        socket.destroy()
      }
    }
    const first = next()
    await truncate('/hook/claude')
    expect(await first).toMatchObject({ type: 'diagnostics' })
    await truncate('/hook/claude')
    await truncate('/hook/copilot')
    await truncate('/hook/claude')
    await truncate('/unknown')
    const nextReport = next()
    port1.postMessage({ type: 'diagnosticsReceived' } satisfies HookIngressInput)
    expect(await nextReport).toEqual({
      type: 'diagnostics',
      droppedTools: 0,
      truncated: [
        { source: 'claude', count: 2, contentLength: 20, bytesRead: 1 },
        { source: 'copilot', count: 1, contentLength: 20, bytesRead: 1 },
        { source: null, count: 1, contentLength: 20, bytesRead: 1 }
      ]
    })
  } finally {
    const closed = once(port1, 'close', { signal: AbortSignal.timeout(2_000) })
    port1.postMessage({ type: 'shutdown' } satisfies HookIngressInput)
    await closed.finally(() => {
      port1.close()
      port2.close()
    })
  }
})
