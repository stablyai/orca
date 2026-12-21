import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { authorizeJiraOAuth, createDirectJiraOAuthBroker } from './oauth-broker'

it('ignores a callback with the wrong state and exchanges the matching code with its PKCE verifier', async () => {
  const reservation = createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const address = reservation.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a loopback port')
  }
  const closed = once(reservation, 'close')
  reservation.close()
  await closed

  const abort = new AbortController()
  const cancelled = expect(
    authorizeJiraOAuth(
      { clientId: 'seed-app', port: address.port, maxTokenSeconds: 600 },
      createDirectJiraOAuthBroker(
        { clientId: 'seed-app', port: address.port, maxTokenSeconds: 600 },
        vi.fn()
      ),
      () => abort.abort(),
      abort.signal
    )
  ).rejects.toThrow('cancelled')
  await cancelled

  let authorization: URL | undefined
  const config = { clientId: 'seed-app', port: address.port, maxTokenSeconds: 600 }
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      access_token: 'seed-access',
      refresh_token: 'seed-refresh',
      expires_in: 3600
    })
  )
  await expect(
    authorizeJiraOAuth(config, createDirectJiraOAuthBroker(config, request), async (url) => {
      authorization = new URL(url)
      const callback = `http://127.0.0.1:${address.port}/callback`
      expect((await fetch(`${callback}?state=wrong&code=discarded`)).status).toBe(400)
      expect(request).not.toHaveBeenCalled()
      const state = authorization.searchParams.get('state')
      await fetch(`${callback}?state=${state}&code=accepted`).catch(() => {})
    })
  ).resolves.toMatchObject({ accessToken: 'seed-access' })

  expect(request).toHaveBeenCalledTimes(1)
  const [url, init] = request.mock.calls[0]
  const body = JSON.parse(String(init?.body))
  expect(url).toBe('https://auth.atlassian.com/oauth/token')
  expect(init?.redirect).toBe('error')
  expect(body).toMatchObject({ client_id: 'seed-app', code: 'accepted' })
  expect(body).not.toHaveProperty('client_secret')
  expect(authorization?.searchParams.get('code_challenge_method')).toBe('S256')
  expect(authorization?.searchParams.get('code_challenge')).toBe(
    createHash('sha256').update(body.code_verifier).digest('base64url')
  )
})
