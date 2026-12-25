import { describe, expect, it } from 'vitest'
import {
  createAdminIdentityVerifier,
  createRegionalRehomeControlApplyTokenVerifier,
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

describe('combined relay configuration', () => {
  it('starts without cloud admin variables and reuses its public URL as the cell URL', () => {
    const config = loadRelayConfig(baseEnv)
    expect(config.role).toBe('combined')
    expect(config.cellUrl).toBe(baseEnv.ORCA_RELAY_PUBLIC_URL)
    expect(config.adminAudience).toBe('')
    expect(config.deployServiceAccount).toBe('')
  })

  it('rejects a partially configured cloud admin environment', () => {
    expect(() =>
      loadRelayConfig({ ...baseEnv, ORCA_RELAY_ADMIN_AUDIENCE: 'https://admin.example.test' })
    ).toThrow()
    expect(() => loadRelayConfig({ ...baseEnv, ORCA_RELAY_ROLE: 'director' })).toThrow()
  })

  it('fails closed without contacting a remote key set when admin auth is absent', async () => {
    const config = loadRelayConfig(baseEnv)
    await expect(createAdminIdentityVerifier(config)('token')).resolves.toBeNull()
    await expect(createRegionalRehomeControlApplyTokenVerifier(config)('token')).resolves.toBe(
      false
    )
    await expect(createRuntimeTokenVerifier(config)('token')).resolves.toBe(false)
  })
})
