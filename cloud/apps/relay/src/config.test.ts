import { expect, it } from 'vitest'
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
