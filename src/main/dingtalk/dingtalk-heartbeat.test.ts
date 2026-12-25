import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { exchangeFrame, fakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import { DingTalkDiagnostics } from './dingtalk-diagnostics'
import { DingTalkHttp } from './dingtalk-http'
import { DingTalkStream } from './dingtalk-stream'

async function openStream(autoPong: boolean) {
  const server = await fakeDingTalkServer(autoPong)
  const connected = Promise.withResolvers<void>()
  const states: string[] = []
  const client = new DingTalkStream({
    http: new DingTalkHttp({ baseUrl: server.url, fetch }),
    credentials: { clientId: 'test', clientSecret: 'fixture' },
    diagnostics: new DingTalkDiagnostics(),
    onState: (state) => {
      states.push(state)
      if (state === 'connected') {
        connected.resolve()
      }
    },
    onMessage: async () => expect.fail('no robot messages during idle time'),
    allowLoopback: true
  })
  const incoming = server.nextSocket()
  client.start()
  const socket = await incoming
  await connected.promise
  return { server, socket, client, states }
}

it('keeps an idle Stream connected for fifteen minutes through ping and pong alone', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { server, socket, client, states } = await openStream(true)
  try {
    for (let tick = 0; tick < 30; tick++) {
      const ping = once(socket, 'ping')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(states).not.toContain('reconnecting')
      await ping
    }
    expect(states).toEqual(['connecting', 'connected'])
    expect(server.requests.filter(({ path }) => path.endsWith('/open'))).toHaveLength(1)
    client.stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(states.at(-1)).toBe('off')
  } finally {
    client.stop()
    vi.useRealTimers()
    await server.close()
  }
})

it('reopens a silent Stream even when outgoing pings and invalid incoming frames continue', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { server, socket, client, states } = await openStream(false)
  try {
    const ping = once(socket, 'ping')
    await vi.advanceTimersByTimeAsync(90_000)
    await ping
    await exchangeFrame(socket, 'UNKNOWN', 'unknown', 'malformed', {})
    expect(states).toEqual(['connecting', 'connected'])
    const next = server.nextSocket()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(states.at(-1)).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1_300)
    expect(await next).not.toBe(socket)
    expect(server.requests.filter(({ path }) => path.endsWith('/open'))).toHaveLength(2)
  } finally {
    client.stop()
    vi.useRealTimers()
    await server.close()
  }
})
