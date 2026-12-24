import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetGhRateLimitBreaker,
  getGhRateLimitBlockedUntilMs,
  ghRateLimitScopeKey
} from '../../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import {
  _resetGitHubReleaseFetchCache,
  fetchGitHubPublicApiJson,
  registerGitHubReleaseApiAuthHooks
} from './github-release-fetch'

const NATIVE_SCOPE = ghRateLimitScopeKey('native', 'github.com')
const FUTURE_RESET_EPOCH_SECONDS = 4_102_444_800
const CHECK_NOW_MS = 1_000_000

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Expected TCP server address')
  }
  try {
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

afterEach(() => {
  _resetGitHubReleaseFetchCache()
  _resetGhRateLimitBreaker()
})

describe('fetchGitHubPublicApiJson', () => {
  it('authenticates, revalidates 304 without debiting quota, and falls back on 401/403', async () => {
    const requests: { path: string; auth?: string; ifNoneMatch?: string }[] = []
    let coreSpends = 0
    let rejections = 0
    let currentToken: string | null = 'good-token'

    registerGitHubReleaseApiAuthHooks({
      resolveToken: async () =>
        currentToken ? { token: currentToken, rateLimitScope: NATIVE_SCOPE } : null,
      rejectToken: () => {
        rejections += 1
        currentToken = null
      },
      noteCoreSpend: () => {
        coreSpends += 1
      }
    })

    await withServer(
      (req, res) => {
        const path = req.url ?? '/'
        requests.push({
          path,
          auth: req.headers.authorization,
          ifNoneMatch: req.headers['if-none-match']
        })
        if (path === '/etag') {
          if (req.headers['if-none-match'] === '"v1"') {
            res.writeHead(304)
            res.end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json', etag: '"v1"' })
          res.end(JSON.stringify({ tag_name: 'v1.0.0' }))
          return
        }
        if (path === '/bad-token') {
          if (req.headers.authorization) {
            res.writeHead(401)
            res.end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ tag_name: 'v2.0.0' }))
          return
        }
        if (path === '/rate-limited') {
          if (req.headers.authorization) {
            res.writeHead(403, {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(FUTURE_RESET_EPOCH_SECONDS)
            })
            res.end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ tag_name: 'v3.0.0' }))
          return
        }
        res.writeHead(404)
        res.end()
      },
      async (baseUrl) => {
        // 1. Authenticated fetch + ETag 304 revalidation (304 must not debit core quota).
        expect(await fetchGitHubPublicApiJson(`${baseUrl}/etag`)).toEqual({ tag_name: 'v1.0.0' })
        expect(await fetchGitHubPublicApiJson(`${baseUrl}/etag`)).toEqual({ tag_name: 'v1.0.0' })
        expect(coreSpends).toBe(1)
        expect(requests[0].auth).toBe('Bearer good-token')
        expect(requests[1].ifNoneMatch).toBe('"v1"')

        // 2. 401 rejects stale token and retries unauthenticated.
        currentToken = 'stale-token'
        expect(await fetchGitHubPublicApiJson(`${baseUrl}/bad-token`)).toEqual({
          tag_name: 'v2.0.0'
        })
        expect(rejections).toBe(1)
        expect(coreSpends).toBe(1)

        // 3. 403 primary rate limit trips breaker and retries unauthenticated; next call skips token.
        currentToken = 'exhausted-token'
        expect(await fetchGitHubPublicApiJson(`${baseUrl}/rate-limited`)).toEqual({
          tag_name: 'v3.0.0'
        })
        expect(getGhRateLimitBlockedUntilMs('core', CHECK_NOW_MS, NATIVE_SCOPE)).toBe(
          FUTURE_RESET_EPOCH_SECONDS * 1000
        )
        const countBefore = requests.length
        expect(await fetchGitHubPublicApiJson(`${baseUrl}/rate-limited`)).toEqual({
          tag_name: 'v3.0.0'
        })
        expect(requests[countBefore].auth).toBeUndefined()
      }
    )
  })

  it('reads anonymously after a token-bearing 403 that is not a quota limit, keeping the token', async () => {
    let rejections = 0
    registerGitHubReleaseApiAuthHooks({
      resolveToken: async () => ({ token: 'sso-token', rateLimitScope: NATIVE_SCOPE }),
      rejectToken: () => {
        rejections += 1
      },
      noteCoreSpend: () => {}
    })
    const auths: (string | undefined)[] = []
    await withServer(
      (req, res) => {
        auths.push(req.headers.authorization)
        if (req.headers.authorization) {
          res.writeHead(403, { 'x-ratelimit-remaining': '4999' })
          res.end(
            JSON.stringify({ message: 'Resource protected by organization SAML enforcement.' })
          )
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ tag_name: 'v4.0.0' }))
      },
      async (baseUrl) => {
        expect(await fetchGitHubPublicApiJson(`${baseUrl}/sso`)).toEqual({ tag_name: 'v4.0.0' })
        expect(auths).toEqual(['Bearer sso-token', undefined])
        expect(rejections).toBe(0)
        expect(getGhRateLimitBlockedUntilMs('core', CHECK_NOW_MS, NATIVE_SCOPE)).toBeNull()
      }
    )
  })

  it('fails a secondary-limit 403 without an anonymous retry, keeping the token', async () => {
    let rejections = 0
    registerGitHubReleaseApiAuthHooks({
      resolveToken: async () => ({ token: 'busy-token', rateLimitScope: NATIVE_SCOPE }),
      rejectToken: () => {
        rejections += 1
      },
      noteCoreSpend: () => {}
    })
    const auths: (string | undefined)[] = []
    await withServer(
      (req, res) => {
        auths.push(req.headers.authorization)
        if (req.headers.authorization) {
          // One limit names itself with retry-after, the other only in its message.
          const headed = req.url === '/secondary-headed'
          res.writeHead(403, {
            'x-ratelimit-remaining': '4999',
            ...(headed ? { 'retry-after': '60' } : {})
          })
          res.end(
            JSON.stringify({
              message: headed ? 'Forbidden' : 'You have exceeded a secondary rate limit.'
            })
          )
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ tag_name: 'v5.0.0' }))
      },
      async (baseUrl) => {
        await expect(fetchGitHubPublicApiJson(`${baseUrl}/secondary-headed`)).rejects.toThrow('403')
        await expect(fetchGitHubPublicApiJson(`${baseUrl}/secondary-body`)).rejects.toThrow('403')
        expect(auths).toEqual(['Bearer busy-token', 'Bearer busy-token'])
        expect(rejections).toBe(0)
        expect(getGhRateLimitBlockedUntilMs('core', CHECK_NOW_MS, NATIVE_SCOPE)).toBeNull()
      }
    )
  })
})
