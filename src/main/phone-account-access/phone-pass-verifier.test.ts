import { generateKeyPairSync } from 'node:crypto'
import { beforeEach, expect, it } from 'vitest'
import { PhonePassVerifier } from './phone-pass-verifier'
import { AUTH, auth, authFetch, firstKey, pass, resetAuth } from './phone-pass.test-fixture'

beforeEach(resetAuth)

it('fetches the keys once for passes that arrive together', async () => {
  const verifier = new PhonePassVerifier({ origin: AUTH, fetchImpl: authFetch })
  const checked = await Promise.all([pass(), pass(), pass()].map((made) => verifier.verify(made)))
  expect(checked).toMatchObject([{ accountId: 'ada' }, { accountId: 'ada' }, { accountId: 'ada' }])
  expect(auth.fetches).toHaveLength(1)
})

it('passes over published keys of another kind', async () => {
  const odd = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' })
  const verifier = new PhonePassVerifier({
    origin: AUTH,
    fetchImpl: async (input) => {
      const published = await authFetch(input)
      const { keys } = await published.json()
      const others = [{ ...odd, kid: 'odd' }, { kty: 'oct', k: 'c2VjcmV0', kid: 'secret' }, odd]
      return Response.json({ keys: [...others, ...keys] }, { headers: published.headers })
    }
  })
  expect(await verifier.verify(pass())).toMatchObject({ accountId: 'ada' })
  expect(await verifier.verify(pass({}, { ...firstKey, kid: 'odd' }))).toBe('bad_pass')
})
