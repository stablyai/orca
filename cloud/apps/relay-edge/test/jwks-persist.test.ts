// A malformed 200 from auth must not replace the colo's last good key set.
import { exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose'
import { afterEach, expect, it, vi } from 'vitest'
import { persistingFetch, withPersistedFallback } from '../src/jwks-persist'

afterEach(() => vi.unstubAllGlobals())

it('still verifies from the last good set after auth serves one jose would refuse', async () => {
  const store = new Map<string, Response>()
  vi.stubGlobal('caches', {
    default: {
      put: async (req: Request, res: Response) => void store.set(req.url, res),
      match: async (req: Request) => store.get(req.url)?.clone()
    }
  })
  const { publicKey, privateKey } = await generateKeyPair('ES256')
  const good = { keys: [{ ...(await exportJWK(publicKey)), kid: 'k', alg: 'ES256' }] }
  const url = 'https://auth.test.invalid/jwks'
  const bodies = [JSON.stringify(good), '{"keys":[null]}']
  vi.stubGlobal('fetch', async () => new Response(bodies.shift(), { status: 200 }))
  const fetchKeys = persistingFetch(url)
  await fetchKeys(url, {})
  await fetchKeys(url, {})

  const keys = withPersistedFallback(url, async () => {
    throw new Error('auth keys unusable')
  })
  const token = await new SignJWT({ sub: 'desktop' })
    .setProtectedHeader({ alg: 'ES256', kid: 'k' })
    .sign(privateKey)
  expect((await jwtVerify(token, keys)).payload.sub).toBe('desktop')
})
