import type * as Net from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserNetworkDeferredSocket } from '../../network/execution-routes/browser-network-deferred-socket'
import { LocalSshBrowserRoute } from './local-ssh-browser-route'

// Feed the admitted client entirely in memory. No OS owner lookup or listener.
const listener = vi.hoisted(() => ({ accept: (_socket: Duplex) => {} }))
vi.mock('node:net', async (importOriginal) => ({
  ...(await importOriginal<typeof Net>()),
  createServer: (accept: typeof listener.accept) => {
    listener.accept = accept
    return { listening: false }
  }
}))
vi.mock('../../network/tunnels/remote-browser-socks-client-owner', () => ({
  createSocksClientAdmission: () => (_socket: Duplex, admit: () => void) => admit()
}))

afterEach(() => vi.useRealTimers())

function request() {
  const replies: Buffer[] = []
  const client = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      replies.push(chunk)
      done()
    }
  })
  listener.accept(client)
  client.emit('data', Buffer.from([5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, 1, 187]))
  return { client, replies }
}

it('does not credit earlier prompts to a later request joining the same route', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const ready = Promise.withResolvers<void>()
  const route = new LocalSshBrowserRoute('fixture', {
    getAuthority: () => ({ providerEpoch: 'epoch', connectionGeneration: 1 }),
    resolveExecutionRoute: async (context) => {
      const start = performance.now()
      context.trackSshCredentialWait?.(() => Math.min(11_000, performance.now() - start))
      await ready.promise
      throw new Error('fixture closed')
    }
  })
  try {
    const first = request()
    await vi.advanceTimersByTimeAsync(11_000)
    expect(first.client.destroyed).toBe(false)
    const late = request()
    await vi.advanceTimersByTimeAsync(10_001)
    expect(late.client.destroyed).toBe(true)
    expect(first.client.destroyed).toBe(true)
  } finally {
    ready.resolve()
    await route.close()
  }
})

it.each([true, false])(
  'counts only credential time while resolving an expired local route (prompt %s)',
  async (prompt) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const ready = Promise.withResolvers<void>()
    let current = true
    const connect = vi.fn(() => {
      const socket = new BrowserNetworkDeferredSocket()
      socket.attach(new PassThrough())
      return socket
    })
    const route = new LocalSshBrowserRoute('fixture', {
      getAuthority: () => ({ providerEpoch: 'epoch', connectionGeneration: current ? 1 : 2 }),
      resolveExecutionRoute: async (context) => {
        if (!current) {
          const start = performance.now()
          context.trackSshCredentialWait?.(() => (prompt ? performance.now() - start : 0))
          await ready.promise
        }
        return { key: 'fixture', connect, isValid: () => current, close: () => {} }
      }
    })
    try {
      expect(await route.probeForwarding()).toBe('ok')
      current = false
      const { client, replies } = request()
      await vi.advanceTimersByTimeAsync(11_000)
      expect(client.destroyed).toBe(!prompt)
      ready.resolve()
      await vi.advanceTimersByTimeAsync(0)
      if (prompt) {
        expect(replies.at(-1)).toHaveLength(10)
        expect(replies.at(-1)?.[1]).toBe(0)
      } else {
        expect(connect).not.toHaveBeenCalled()
      }
    } finally {
      ready.resolve()
      await route.close()
    }
  }
)
