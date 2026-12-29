import { describe, expect, it } from 'vitest'
import { loadRelayConfig } from './config.js'

const BASE_ENV = {
  ORCA_RELAY_PUBLIC_URL: 'https://relay.example.test',
  ORCA_RELAY_CELL_URL: 'https://cell.example.test',
  ORCA_RELAY_AUTH_ISSUER: 'https://auth.example.test',
  ORCA_RELAY_JWKS_URL: 'https://auth.example.test/.well-known/jwks.json',
  ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: 'k'.repeat(32),
  ORCA_RELAY_ADMIN_AUDIENCE: 'https://admin.example.test',
  ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT: 'deploy@example.test'
} as const

const COMBINED_CAP_ERROR =
  'connection hard cap and unobserved bound are not supported in combined mode because combined relays do not send cell heartbeats'

describe('loadRelayConfig cell connection caps', () => {
  it('rejects connection cap env vars in default and explicit combined mode', () => {
    expect(() =>
      loadRelayConfig({
        ...BASE_ENV,
        ORCA_RELAY_CELL_CONNECTION_HARD_CAP: '600',
        ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND: '10'
      })
    ).toThrow(COMBINED_CAP_ERROR)

    expect(() =>
      loadRelayConfig({
        ...BASE_ENV,
        ORCA_RELAY_ROLE: 'combined',
        ORCA_RELAY_CELL_CONNECTION_HARD_CAP: '600',
        ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND: '10'
      })
    ).toThrow(COMBINED_CAP_ERROR)

    expect(() =>
      loadRelayConfig({
        ...BASE_ENV,
        ORCA_RELAY_ROLE: 'combined',
        ORCA_RELAY_CELL_CONNECTION_HARD_CAP: '600'
      })
    ).toThrow(COMBINED_CAP_ERROR)

    expect(() =>
      loadRelayConfig({
        ...BASE_ENV,
        ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND: '10'
      })
    ).toThrow(COMBINED_CAP_ERROR)
  })

  it('allows uncapped combined mode, capped cell mode, and capped director cells', () => {
    const combined = loadRelayConfig(BASE_ENV)
    expect(combined.role).toBe('combined')
    expect(combined.connectionHardCap).toBeUndefined()
    expect(combined.connectionUnobservedBound).toBeUndefined()

    const cell = loadRelayConfig({
      ...BASE_ENV,
      ORCA_RELAY_ROLE: 'cell',
      ORCA_RELAY_CELL_ID: 'cell-1',
      ORCA_RELAY_CELL_CONNECTION_HARD_CAP: '600',
      ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND: '10'
    })
    expect(cell.role).toBe('cell')
    expect(cell.connectionHardCap).toBe(600)
    expect(cell.connectionUnobservedBound).toBe(10)

    const director = loadRelayConfig({
      ...BASE_ENV,
      ORCA_RELAY_ROLE: 'director',
      ORCA_RELAY_CELLS_JSON: JSON.stringify([
        {
          id: 'cell-1',
          url: 'https://cell-1.example.test',
          capacityRequests: 900,
          connectionHardCap: 600,
          connectionUnobservedBound: 10
        }
      ])
    })
    expect(director.role).toBe('director')
    expect(director.cells[0]?.connectionHardCap).toBe(600)
    expect(director.cells[0]?.connectionUnobservedBound).toBe(10)
  })
})
