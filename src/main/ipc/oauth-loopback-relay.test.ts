import { afterEach, describe, expect, it } from 'vitest'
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
