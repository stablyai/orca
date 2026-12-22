import { createServer } from 'node:http'
import { connect } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOauthLoopbackRelay } from './oauth-loopback-relay'

describe('createOauthLoopbackRelay', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('rejects unarmed/forged/duplicate hits, isolates owners, and holds the tab until finish', async () => {
    const relay = createOauthLoopbackRelay(5_000)
    const opened = await relay.open(1, {
      host: '127.0.0.1',
      port: 0,
      path: '/callback',
      requireState: true,
      timeoutMs: 10_000
    })
    expect(opened).not.toBeNull()
    const { listenerId, port } = opened!
    cleanups.push(() => relay.cancel(1, listenerId))

    const base = `http://127.0.0.1:${port}/callback`

    // Unarmed hits are rejected as stray without closing the listener.
    expect((await fetch(`${base}?code=abc&state=s1`)).status).toBe(400)
    // Another window cannot arm or cancel this listener.
    expect(relay.arm(2, listenerId, 's1')).toBe(false)
    relay.cancel(2, listenerId)
    expect(relay.activeCount()).toBe(1)

    expect(relay.arm(1, listenerId, 'secret-state')).toBe(true)

    // Wrong state, duplicate keys, and missing code/error stay stray.
    expect((await fetch(`${base}?code=abc&state=wrong`)).status).toBe(400)
    expect((await fetch(`${base}?code=a&code=b&state=secret-state`)).status).toBe(400)
    expect((await fetch(`${base}?state=secret-state`)).status).toBe(400)

    const waitPromise = relay.wait(1, listenerId)
    const browserResponsePromise = fetch(`${base}?code=auth-code-1&state=secret-state`)

    const received = await waitPromise
    expect(received).toEqual({
      status: 'received',
      callbackUrl: `${base}?code=auth-code-1&state=secret-state`,
      query: 'code=auth-code-1&state=secret-state'
    })

    // Cross-owner finish is ignored; owner finish sends the outcome page and cleans up.
    relay.finish(2, listenerId, { ok: false, heading: 'Wrong owner' })
    expect(relay.activeCount()).toBe(1)

    relay.finish(1, listenerId, { ok: true })
    const response = await browserResponsePromise
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('Signed in')
    expect(relay.activeCount()).toBe(0)
  })

  it('returns null cleanly when an explicit port is already in use and cleans up on owner abort', async () => {
    const relay = createOauthLoopbackRelay(5_000)

    // Occupy a loopback port so explicit bind fails with EADDRINUSE.
    const blocker = createServer((_, res) => res.end('busy'))
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())))
    const address = blocker.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address')
    }

    const busy = await relay.open(1, {
      host: 'localhost',
      port: address.port,
      path: '/callback',
      expectedState: 's2',
      timeoutMs: 5_000
    })
    expect(busy).toBeNull()
    expect(relay.activeCount()).toBe(0)

    // Owner window closing/reloading aborts and removes the listener.
    const ownerAbort = new AbortController()
    const owned = await relay.open(
      1,
      { host: 'localhost', port: 0, path: '/cb', expectedState: 's3', timeoutMs: 10_000 },
      ownerAbort.signal
    )
    expect(owned).not.toBeNull()
    expect(relay.activeCount()).toBe(1)

    const waitPromise = relay.wait(1, owned!.listenerId)
    ownerAbort.abort()
    expect(await waitPromise).toEqual({ status: 'ended' })
    expect(relay.activeCount()).toBe(0)
  })

  it('releases the bound port when the browser closes mid-exchange and disposes on invalid open', async () => {
    const relay = createOauthLoopbackRelay(5_000)

    const onDispose = vi.fn()
    await expect(relay.open(1, { path: 'not-a-path' }, undefined, onDispose)).rejects.toThrow()
    expect(onDispose).toHaveBeenCalledTimes(1)

    const opened = await relay.open(1, {
      host: '127.0.0.1',
      port: 0,
      path: '/callback',
      expectedState: 's-close',
      timeoutMs: 10_000
    })
    expect(opened).not.toBeNull()
    const { listenerId, port } = opened!

    const waitPromise = relay.wait(1, listenerId)
    // Connect raw socket, read the initial held chunk, then drop the connection before finish().
    await new Promise<void>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(
          `GET /callback?code=c1&state=s-close HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`
        )
      })
      socket.once('data', () => {
        socket.once('close', () => resolve())
        socket.resetAndDestroy()
      })
      socket.once('error', reject)
    })

    expect(await waitPromise).toMatchObject({ status: 'received', query: 'code=c1&state=s-close' })
    relay.finish(1, listenerId, { ok: true })
    expect(relay.activeCount()).toBe(0)

    // Port must be released promptly despite the destroyed browser socket.
    await vi.waitFor(
      async () => {
        const probe = createServer((_, res) => res.end('ok'))
        await new Promise<void>((resolve, reject) => {
          probe.once('error', reject)
          probe.listen(port, '127.0.0.1', () => resolve())
        })
        await new Promise<void>((resolve) => probe.close(() => resolve()))
      },
      { timeout: 1_000, interval: 15 }
    )
  })

  it('accepts connector callbacks only for the starting nonce and valid code, rejecting wrong-attempt nonces as stray', async () => {
    const relay = createOauthLoopbackRelay(5_000)
    const nonce = 'n'.repeat(43)
    const wrongNonce = 'w'.repeat(43)
    const code = 'r'.repeat(43)
    const opened = await relay.open(1, {
      host: '127.0.0.1',
      port: 0,
      path: '/connector/done',
      mode: 'connector',
      expectedState: nonce,
      requireState: true,
      timeoutMs: 10_000
    })
    expect(opened).not.toBeNull()
    const { listenerId, port } = opened!
    cleanups.push(() => relay.cancel(1, listenerId))

    const base = `http://127.0.0.1:${port}/connector/done`

    // Wrong-attempt nonce, malformed result, duplicate params, and OAuth-shaped hits stay stray.
    expect((await fetch(`${base}?r=${code}&n=${wrongNonce}`)).status).toBe(400)
    expect((await fetch(`${base}?r=too-short&n=${nonce}`)).status).toBe(400)
    expect((await fetch(`${base}?r=${code}&n=${nonce}&n=${wrongNonce}`)).status).toBe(400)
    expect((await fetch(`${base}?code=${code}&state=${nonce}`)).status).toBe(400)
    expect(relay.activeCount()).toBe(1)

    const waitPromise = relay.wait(1, listenerId)
    const browserResponsePromise = fetch(`${base}?r=${code}&n=${nonce}`)

    expect(await waitPromise).toEqual({
      status: 'received',
      callbackUrl: `${base}?r=${code}&n=${nonce}`,
      query: `r=${code}&n=${nonce}`
    })

    relay.finish(1, listenerId, { ok: true })
    const response = await browserResponsePromise
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Signed in')
    expect(relay.activeCount()).toBe(0)
  })
})
