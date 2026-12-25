import type * as jose from 'jose'
import { describe, expect, it, vi } from 'vitest'

const { createRemoteJWKSetSpy, jwksResolverSpy } = vi.hoisted(() => {
  const resolverSpy = vi.fn(() => {
    throw new Error('unexpected remote JWKS lookup')
  })
  return {
    jwksResolverSpy: resolverSpy,
    createRemoteJWKSetSpy: vi.fn(() => resolverSpy)
  }
})

vi.mock('jose', async (importOriginal) => {
  const actual = await importOriginal<typeof jose>()
  return {
    ...actual,
    createRemoteJWKSet: createRemoteJWKSetSpy
  }
})

import {
  createAdminIdentityVerifier,
  createReadOnlyAdminTokenVerifier,
  createRegionalRehomeControlApplyTokenVerifier,
  createRegionalRehomeRuntimeTokenVerifier,
  createRuntimeTokenVerifier
} from './authentication/admin-token-verifier.js'
import { loadRelayConfig } from './config.js'

it('rejects cell caps before a combined relay can persist a limit it cannot report against', () => {
  const env = {
    ORCA_RELAY_PUBLIC_URL: 'https://relay.example.test',
    ORCA_RELAY_CELL_URL: 'https://cell.example.test',
    ORCA_RELAY_AUTH_ISSUER: 'https://auth.example.test',
    ORCA_RELAY_JWKS_URL: 'https://auth.example.test/.well-known/jwks.json',
    ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: 'k'.repeat(32),
    ORCA_RELAY_ADMIN_AUDIENCE: 'https://admin.example.test',
    ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT: 'deploy@example.test',
    ORCA_RELAY_CELL_CONNECTION_HARD_CAP: '600',
    ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND: '0'
  }

  expect(loadRelayConfig({ ...env, ORCA_RELAY_ROLE: 'cell' }).connectionHardCap).toBe(600)
  expect(() => loadRelayConfig(env)).toThrow(/combined/)
  expect(() => loadRelayConfig({ ...env, ORCA_RELAY_ROLE: 'combined' })).toThrow(/combined/)
})

const baseEnv = {
  ORCA_RELAY_PUBLIC_URL: 'https://relay.example.test',
  ORCA_RELAY_AUTH_ISSUER: 'https://auth.example.test',
  ORCA_RELAY_JWKS_URL: 'https://auth.example.test/.well-known/jwks.json',
  ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: 'a'.repeat(32),
  ORCA_RELAY_PUBLIC_ASSIGNMENTS_ENABLED: 'false',
  ORCA_RELAY_REGIONAL_PLACEMENT_ENABLED: 'false'
}

const directorCellsJson = JSON.stringify([
  { id: 'cell-1', url: 'https://cell-1.example.test', capacityRequests: 100 }
])

function toBase64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

const wellFormedRs256Token = [
  toBase64Url({ alg: 'RS256', typ: 'JWT', kid: 'test-key' }),
  toBase64Url({
    iss: 'https://accounts.google.com',
    aud: 'https://admin.example.test',
    email: 'deploy@example.test',
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 300
  }),
  Buffer.alloc(32, 1).toString('base64url')
].join('.')

describe('combined relay configuration', () => {
  it('starts without cloud admin variables and reuses its public URL as the cell URL', () => {
    const config = loadRelayConfig(baseEnv)
    expect(config.role).toBe('combined')
    expect(config.cellUrl).toBe(baseEnv.ORCA_RELAY_PUBLIC_URL)
    expect(config.adminAudience).toBe('')
    expect(config.deployServiceAccount).toBe('')
  })

  it('rejects a partially configured cloud admin environment and director without admin settings', () => {
    expect(() =>
      loadRelayConfig({ ...baseEnv, ORCA_RELAY_ADMIN_AUDIENCE: 'https://admin.example.test' })
    ).toThrow(/ORCA_RELAY_CELL_URL[\s\S]*ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT/)
    expect(() =>
      loadRelayConfig({
        ...baseEnv,
        ORCA_RELAY_ROLE: 'director',
        ORCA_RELAY_CELLS_JSON: directorCellsJson
      })
    ).toThrow(
      /ORCA_RELAY_CELL_URL[\s\S]*ORCA_RELAY_ADMIN_AUDIENCE[\s\S]*ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT/
    )
  })

  it('fails closed without contacting a remote key set when admin auth is absent', async () => {
    createRemoteJWKSetSpy.mockClear()
    jwksResolverSpy.mockClear()

    const config = loadRelayConfig({
      ...baseEnv,
      ORCA_RELAY_HEARTBEAT_AUDIENCE: 'https://relay.example.test/v1/admin/cell-heartbeat',
      ORCA_RELAY_MONITOR_SERVICE_ACCOUNT: 'monitor@example.test'
    })

    await expect(createAdminIdentityVerifier(config)(wellFormedRs256Token)).resolves.toBeNull()
    await expect(createReadOnlyAdminTokenVerifier(config)(wellFormedRs256Token)).resolves.toBe(
      false
    )
    await expect(
      createRegionalRehomeControlApplyTokenVerifier(config)(wellFormedRs256Token)
    ).resolves.toBe(false)
    await expect(createRuntimeTokenVerifier(config)(wellFormedRs256Token)).resolves.toBe(false)
    await expect(
      createRegionalRehomeRuntimeTokenVerifier({
        ...config,
        rehomeAudience: 'https://relay.example.test/v1/admin/host-drain'
      })(wellFormedRs256Token)
    ).resolves.toBe(false)

    expect(createRemoteJWKSetSpy).not.toHaveBeenCalled()
    expect(jwksResolverSpy).not.toHaveBeenCalled()
  })
})
