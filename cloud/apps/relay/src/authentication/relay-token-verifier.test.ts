// Guards a security hole: a self-hosted relay that trusts a shared issuer, where a broken or empty
// account list would silently let every account that issuer signs for use the relay.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { expect, it } from 'vitest'
import { loadRelayConfig } from '../config.js'
import { createRelayTokenVerifier } from './relay-token-verifier.js'

const ISSUER = 'https://auth.example.test'

function configAllowing(users: string) {
  return loadRelayConfig({
    ORCA_RELAY_PUBLIC_URL: 'https://relay.example.test',
    ORCA_RELAY_CELL_URL: 'https://relay.example.test',
    ORCA_RELAY_AUTH_ISSUER: ISSUER,
    ORCA_RELAY_JWKS_URL: `${ISSUER}/.well-known/jwks.json`,
    ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: 'k'.repeat(32),
    ORCA_RELAY_ADMIN_AUDIENCE: 'https://admin.example.test',
    ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT: 'deploy@example.test',
    ORCA_RELAY_ALLOWED_USERS: users
  })
}

it('accepts listed accounts and refuses another account the same issuer signed', async () => {
  const { privateKey, publicKey } = await generateKeyPair('ES256')
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: 'ES256' }] })
  const verify = createRelayTokenVerifier(configAllowing('usr_owner, usr_second'), jwks)
  const tokenFor = (sub: string) =>
    new SignJWT({ prof: 'profile', relayHostId: 'A'.repeat(16), purpose: 'host-control' })
      .setProtectedHeader({ alg: 'ES256' })
      .setSubject(sub)
      .setIssuer(ISSUER)
      .setAudience('orca-relay')
      .setExpirationTime('5m')
      .sign(privateKey)

  expect((await verify(await tokenFor('usr_owner')))?.sub).toBe('usr_owner')
  expect((await verify(await tokenFor('usr_second')))?.sub).toBe('usr_second')
  expect(await verify(await tokenFor('usr_stranger'))).toBeNull()
})

it('refuses to start with an empty account list instead of allowing everyone', () => {
  expect(() => configAllowing(' , ')).toThrow('ORCA_RELAY_ALLOWED_USERS must name at least one')
})
