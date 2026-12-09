import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  loadRelayConfig,
  RELAY_CELL_CONNECTION_HARD_CAP,
  RELAY_DATABASE_POOL_MAX,
  RELAY_DIRECTOR_DATABASE_POOL_MAX,
  RELAY_MAX_CELL_CAPACITY_REQUESTS,
  RELAY_PUBLIC_RESOLVE_CONCURRENCY,
  RELAY_PUBLIC_RESOLVE_WAIT_MS
} from './config.js'
import {
  RELAY_MAX_READINESS_GRACE_MS,
  RELAY_READINESS_JWKS_GRACE_MS,
  RELAY_READINESS_SQL_GRACE_MS
} from './relay-readiness.js'

function cellEnvironment(capacity: number): NodeJS.ProcessEnv {
  return {
    ORCA_RELAY_PUBLIC_URL: 'https://c1.relay.example.com',
    ORCA_RELAY_CELL_URL: 'https://c1.relay.example.com',
    ORCA_RELAY_AUTH_ISSUER: 'https://auth.example.com',
    ORCA_RELAY_JWKS_URL: 'https://auth.example.com/.well-known/jwks.json',
    ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: 'assignment-key-with-at-least-thirty-two-bytes',
    ORCA_RELAY_ROLE: 'cell',
    ORCA_RELAY_CELL_ID: 'gce-c1',
    ORCA_RELAY_CELL_CAPACITY: String(capacity),
    ORCA_RELAY_ADMIN_AUDIENCE: 'https://relay.example.com/v1/admin/drain',
    ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT: 'deploy@example.iam.gserviceaccount.com'
  }
}

describe('GCE relay capacity configuration', () => {
  it('defaults optional region correction off and bounds the cohort', () => {
    const env = cellEnvironment(4_000)
    expect(loadRelayConfig(env).regionCorrectionCohortPercent).toBe(0)
    env.ORCA_RELAY_REGION_CORRECTION_COHORT_PERCENT = '5'
    expect(loadRelayConfig(env).regionCorrectionCohortPercent).toBe(5)
    for (const invalid of ['-1', '101', '1.5', 'not-a-number']) {
      env.ORCA_RELAY_REGION_CORRECTION_COHORT_PERCENT = invalid
      expect(() => loadRelayConfig(env)).toThrow()
    }
  })

  it('defaults reserve rehome on reconnect off and bounds its percent', () => {
    const env = cellEnvironment(4_000)
    expect(loadRelayConfig(env).reserveRehomePercent).toBe(0)
    env.ORCA_RELAY_RESERVE_REHOME_PERCENT = '10'
    expect(loadRelayConfig(env).reserveRehomePercent).toBe(10)
    for (const invalid of ['-1', '101', '1.5', 'not-a-number']) {
      env.ORCA_RELAY_RESERVE_REHOME_PERCENT = invalid
      expect(() => loadRelayConfig(env)).toThrow()
    }
  })

  it('defaults readiness grace to fifteen minutes for JWKS and three for SQL', () => {
    const env = cellEnvironment(4_000)
    expect(loadRelayConfig(env)).toMatchObject({
      readinessJwksGraceMs: RELAY_READINESS_JWKS_GRACE_MS,
      readinessSqlGraceMs: RELAY_READINESS_SQL_GRACE_MS
    })
    expect(RELAY_READINESS_SQL_GRACE_MS).toBeLessThan(RELAY_READINESS_JWKS_GRACE_MS)
    env.ORCA_RELAY_READINESS_JWKS_GRACE_MS = '0'
    env.ORCA_RELAY_READINESS_SQL_GRACE_MS = String(RELAY_MAX_READINESS_GRACE_MS)
    expect(loadRelayConfig(env)).toMatchObject({
      readinessJwksGraceMs: 0,
      readinessSqlGraceMs: RELAY_MAX_READINESS_GRACE_MS
    })
    for (const invalid of ['-1', String(RELAY_MAX_READINESS_GRACE_MS + 1), '1.5', 'soon']) {
      env.ORCA_RELAY_READINESS_JWKS_GRACE_MS = invalid
      expect(() => loadRelayConfig(env)).toThrow()
    }
  })

  it('reads an unset readiness grace variable as the default, never as zero', () => {
    const env = cellEnvironment(4_000)
    env.ORCA_RELAY_READINESS_JWKS_GRACE_MS = ''
    env.ORCA_RELAY_READINESS_SQL_GRACE_MS = ''
    expect(loadRelayConfig(env)).toMatchObject({
      readinessJwksGraceMs: RELAY_READINESS_JWKS_GRACE_MS,
      readinessSqlGraceMs: RELAY_READINESS_SQL_GRACE_MS
    })
  })

  it('requires distinct dedicated admin identities and accepts omitted values', () => {
    const env = cellEnvironment(4_000)
    expect(loadRelayConfig(env)).toMatchObject({
      capacityServiceAccount: undefined,
      asiaProofServiceAccount: undefined,
      monitorServiceAccount: undefined,
      fenceServiceAccount: undefined
    })
    env.ORCA_RELAY_MONITOR_SERVICE_ACCOUNT = ''
    env.ORCA_RELAY_CAPACITY_SERVICE_ACCOUNT = 'capacity@example.iam.gserviceaccount.com'
    env.ORCA_RELAY_ASIA_PROOF_SERVICE_ACCOUNT = 'proof@example.iam.gserviceaccount.com'
    env.ORCA_RELAY_FENCE_SERVICE_ACCOUNT = 'fence@example.iam.gserviceaccount.com'
    expect(loadRelayConfig(env)).toMatchObject({
      capacityServiceAccount: 'capacity@example.iam.gserviceaccount.com',
      asiaProofServiceAccount: 'proof@example.iam.gserviceaccount.com',
      monitorServiceAccount: undefined,
      fenceServiceAccount: 'fence@example.iam.gserviceaccount.com'
    })
    env.ORCA_RELAY_MONITOR_SERVICE_ACCOUNT = env.ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT
    expect(() => loadRelayConfig(env)).toThrow('relay admin service accounts must be distinct')
    env.ORCA_RELAY_MONITOR_SERVICE_ACCOUNT = undefined
    env.ORCA_RELAY_ASIA_PROOF_SERVICE_ACCOUNT = env.ORCA_RELAY_CAPACITY_SERVICE_ACCOUNT
    expect(() => loadRelayConfig(env)).toThrow('relay admin service accounts must be distinct')
  })

  it('requires a distinct paired identity and exact audience for regional host drain', () => {
    const env = cellEnvironment(4_000)
    env.ORCA_RELAY_REHOME_DIRECTOR_SERVICE_ACCOUNT =
      'relay-director@example.iam.gserviceaccount.com'
    expect(() => loadRelayConfig(env)).toThrow(
      'relay rehome identity and audience must be configured together'
    )
    env.ORCA_RELAY_REHOME_AUDIENCE = 'https://relay.example.com/v1/admin/host-drain'
    expect(loadRelayConfig(env)).toMatchObject({
      rehomeDirectorServiceAccount: 'relay-director@example.iam.gserviceaccount.com',
      rehomeAudience: 'https://relay.example.com/v1/admin/host-drain'
    })
    env.ORCA_RELAY_REHOME_AUDIENCE = 'https://relay.example.com/v1/admin/drain'
    expect(() => loadRelayConfig(env)).toThrow(
      'relay rehome audience must target the host drain route'
    )
    env.ORCA_RELAY_REHOME_AUDIENCE = 'https://relay.example.com/v1/admin/host-drain'
    env.ORCA_RELAY_RUNTIME_SERVICE_ACCOUNT =
      env.ORCA_RELAY_REHOME_DIRECTOR_SERVICE_ACCOUNT
    expect(() => loadRelayConfig(env)).toThrow(
      'relay rehome director identity must differ from the cell runtime identity'
    )
  })

  it('accepts a measured capacity above the Cloud Run request ceiling', () => {
    expect(loadRelayConfig(cellEnvironment(4_000)).cells[0]?.capacityRequests).toBe(4_000)
  })

  it('retains a finite process-wide capacity bound', () => {
    expect(() => loadRelayConfig(cellEnvironment(RELAY_MAX_CELL_CAPACITY_REQUESTS + 1))).toThrow()
  })

  it('keeps legacy cells uncapped and requires a supported hard-cap pair', () => {
    const env = cellEnvironment(4_000)
    expect(loadRelayConfig(env)).toMatchObject({
      connectionHardCap: undefined,
      connectionUnobservedBound: undefined
    })

    env.ORCA_RELAY_CELL_CONNECTION_HARD_CAP = String(RELAY_CELL_CONNECTION_HARD_CAP)
    expect(() => loadRelayConfig(env)).toThrow(
      'connection hard cap and unobserved bound must be configured together'
    )
    env.ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND = '60'
    expect(loadRelayConfig(env)).toMatchObject({
      connectionHardCap: 600,
      connectionUnobservedBound: 60
    })
    env.ORCA_RELAY_CELL_CONNECTION_HARD_CAP = '599'
    expect(() => loadRelayConfig(env)).toThrow()
    env.ORCA_RELAY_CELL_CONNECTION_HARD_CAP = '600'
    env.ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND = '500'
    expect(() => loadRelayConfig(env)).toThrow()
    env.ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND = '600'
    expect(() => loadRelayConfig(env)).toThrow()
    env.ORCA_RELAY_CELL_CONNECTION_HARD_CAP = '1000'
    env.ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND = '60'
    expect(loadRelayConfig(env)).toMatchObject({
      connectionHardCap: 1_000,
      connectionUnobservedBound: 60
    })
    env.ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND = '900'
    expect(() => loadRelayConfig(env)).toThrow()
  })

  it('accepts hard-cap metadata in director cell inventory', () => {
    const env = cellEnvironment(4_000)
    env.ORCA_RELAY_ROLE = 'director'
    env.ORCA_RELAY_PUBLIC_URL = 'https://relay.example.com'
    env.ORCA_RELAY_CELL_URL = 'https://relay.example.com'
    env.ORCA_RELAY_CELLS_JSON = JSON.stringify([
      {
        id: 'gce-c7',
        url: 'https://c7.relay.example.com',
        capacityRequests: 4_000,
        connectionHardCap: 1_000,
        connectionUnobservedBound: 60
      }
    ])

    expect(loadRelayConfig(env).cells[0]).toMatchObject({
      connectionHardCap: 1_000,
      connectionUnobservedBound: 60
    })
  })

  it('accepts mixed 600- and 1000-cap director inventory', () => {
    const env = cellEnvironment(4_000)
    env.ORCA_RELAY_ROLE = 'director'
    env.ORCA_RELAY_PUBLIC_URL = 'https://relay.example.com'
    env.ORCA_RELAY_CELL_URL = 'https://relay.example.com'
    env.ORCA_RELAY_CELLS_JSON = JSON.stringify([
      {
        id: 'gce-c1',
        url: 'https://c1.relay.example.com',
        capacityRequests: 4_000,
        connectionHardCap: 600,
        connectionUnobservedBound: 60
      },
      {
        id: 'gce-c2',
        url: 'https://c2.relay.example.com',
        capacityRequests: 4_000,
        connectionHardCap: 1_000,
        connectionUnobservedBound: 60
      }
    ])

    expect(loadRelayConfig(env).cells.map((cell) => cell.connectionHardCap)).toEqual([
      600, 1_000
    ])
  })

  it('accepts only a canonical served image digest', () => {
    const env = cellEnvironment(4_000)
    env.ORCA_RELAY_IMAGE_DIGEST = `sha256:${'a'.repeat(64)}`
    expect(loadRelayConfig(env).imageDigest).toBe(env.ORCA_RELAY_IMAGE_DIGEST)
    env.ORCA_RELAY_IMAGE_DIGEST = 'relay:latest'
    expect(() => loadRelayConfig(env)).toThrow()
  })

  it('accepts a statically declared candidate that starts disabled', () => {
    const env = cellEnvironment(4_000)
    env.ORCA_RELAY_ROLE = 'director'
    env.ORCA_RELAY_PUBLIC_URL = 'https://relay.example.com'
    env.ORCA_RELAY_CELL_URL = 'https://relay.example.com'
    env.ORCA_RELAY_CELLS_JSON = JSON.stringify([
      {
        id: 'gce-candidate',
        url: 'https://candidate.relay.example.com',
        capacityRequests: 4_000,
        region: 'us-central1',
        initiallyEnabled: false
      }
    ])
    expect(loadRelayConfig(env).cells).toEqual([
      {
        id: 'gce-candidate',
        url: 'https://candidate.relay.example.com',
        capacityRequests: 4_000,
        region: 'us-central1',
        initiallyEnabled: false
      }
    ])
  })

  it('reserves a smaller PostgreSQL connection budget for directors', () => {
    const cellEnv = cellEnvironment(4_000)
    expect(loadRelayConfig(cellEnv).databasePoolMax).toBe(RELAY_DATABASE_POOL_MAX)

    const directorEnv: NodeJS.ProcessEnv = { ...cellEnv, ORCA_RELAY_ROLE: 'director' }
    directorEnv.ORCA_RELAY_CELLS_JSON = JSON.stringify([
      {
        id: 'gce-c1',
        url: 'https://c1.relay.example.com',
        capacityRequests: 4_000
      }
    ])
    expect(loadRelayConfig(directorEnv).databasePoolMax).toBe(RELAY_DIRECTOR_DATABASE_POOL_MAX)

    directorEnv.ORCA_RELAY_DATABASE_POOL_MAX = '7'
    expect(loadRelayConfig(directorEnv).databasePoolMax).toBe(7)
  })

  it('defaults to bounded public assignment admission and supports an emergency stop', () => {
    const env = cellEnvironment(4_000)
    expect(loadRelayConfig(env)).toMatchObject({
      publicAssignmentsEnabled: true,
      regionalPlacementEnabled: true,
      publicAssignmentConcurrency: 2,
      publicAssignmentQueueMax: 128,
      publicAssignmentWaitMs: 4_000,
      publicResolveConcurrency: RELAY_PUBLIC_RESOLVE_CONCURRENCY,
      publicResolveWaitMs: RELAY_PUBLIC_RESOLVE_WAIT_MS,
      publicAssignmentRetryAfterSeconds: 5
    })

    env.ORCA_RELAY_PUBLIC_ASSIGNMENTS_ENABLED = 'false'
    env.ORCA_RELAY_REGIONAL_PLACEMENT_ENABLED = 'false'
    env.ORCA_RELAY_PUBLIC_ASSIGNMENT_CONCURRENCY = '4'
    env.ORCA_RELAY_PUBLIC_ASSIGNMENT_QUEUE_MAX = '256'
    env.ORCA_RELAY_PUBLIC_ASSIGNMENT_WAIT_MS = '8000'
    env.ORCA_RELAY_PUBLIC_ASSIGNMENT_RETRY_AFTER_SECONDS = '30'
    expect(loadRelayConfig(env)).toMatchObject({
      publicAssignmentsEnabled: false,
      regionalPlacementEnabled: false,
      publicAssignmentConcurrency: 4,
      publicAssignmentQueueMax: 256,
      publicAssignmentWaitMs: 8_000,
      publicResolveConcurrency: RELAY_PUBLIC_RESOLVE_CONCURRENCY,
      publicResolveWaitMs: RELAY_PUBLIC_RESOLVE_WAIT_MS,
      publicAssignmentRetryAfterSeconds: 30
    })
  })

  it('fails closed when public request lanes exceed the director database pool', () => {
    const env = cellEnvironment(4_000)
    env.ORCA_RELAY_ROLE = 'director'
    env.ORCA_RELAY_CELLS_JSON = JSON.stringify([
      {
        id: 'gce-c1',
        url: 'https://c1.relay.example.com',
        capacityRequests: 4_000
      }
    ])
    env.ORCA_RELAY_DATABASE_POOL_MAX = '2'

    expect(() => loadRelayConfig(env)).toThrow(
      'public relay admission must leave database pool headroom'
    )
  })
})

describe('relay edge configuration', () => {
  function directorEnvironment(): NodeJS.ProcessEnv {
    return {
      ...cellEnvironment(4_000),
      ORCA_RELAY_PUBLIC_URL: 'https://relay.example.com',
      ORCA_RELAY_ROLE: 'director',
      ORCA_RELAY_CELLS_JSON: JSON.stringify([
        { id: 'gce-c1', url: 'https://c1.relay.example.com', capacityRequests: 4_000 }
      ])
    }
  }

  it('is off unless a director names an edge URL, and then defaults to no cohort in us-central1', () => {
    expect(loadRelayConfig(directorEnvironment()).edge).toBeUndefined()
    expect(
      loadRelayConfig({ ...cellEnvironment(4_000), ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com' }).edge
    ).toBeUndefined()
    expect(() =>
      loadRelayConfig({ ...directorEnvironment(), ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com' })
    ).toThrow('ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY')
    const edge = loadRelayConfig({
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }).edge
    expect(edge).toEqual({
      cellUrl: 'https://edge.relay.example.com',
      adminSigningKey: new TextEncoder().encode('edge-admin-key-with-at-least-32-bytes!!'),
      rolloutPercent: 0,
      allowHosts: new Set(),
      allowUsers: new Set(),
      denyHosts: new Set(),
      regions: new Set(['us-central1'])
    })
  })

  it('parses the cohort and refuses unsafe edge settings', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!',
      ORCA_RELAY_EDGE_ROLLOUT_PERCENT: '10',
      ORCA_RELAY_EDGE_ALLOW_HOSTS: 'abcdefghijklmnop, ABCDEFGHIJKLMNOP',
      ORCA_RELAY_EDGE_DENY_HOSTS: 'zzzzzzzzzzzzzzzz',
      ORCA_RELAY_EDGE_ALLOW_USERS: ' user_01ABC , 6b1f-uuid ',
      ORCA_RELAY_EDGE_REGIONS: 'us-central1,asia-east2'
    }
    expect(loadRelayConfig(env).edge).toMatchObject({
      rolloutPercent: 10,
      allowHosts: new Set(['abcdefghijklmnop', 'ABCDEFGHIJKLMNOP']),
      allowUsers: new Set(['user_01ABC', '6b1f-uuid']),
      denyHosts: new Set(['zzzzzzzzzzzzzzzz']),
      regions: new Set(['us-central1', 'asia-east2'])
    })
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_ROLLOUT_PERCENT: '101' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_ALLOW_HOSTS: 'short' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_ALLOW_USERS: 'a b' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONS: 'europe-west1' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com/path' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_CELL_URL: 'https://c1.relay.example.com' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_CELL_URL: 'https://relay.example.com' })).toThrow()
  })

  it('parses the front door allowlist and refuses non-origins, http, the edge URL and the director URL', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge?.frontDoorUrls).toBeUndefined()
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_FRONT_DOOR_URLS: '' }).edge?.frontDoorUrls).toBeUndefined()
    expect(
      loadRelayConfig({ ...env, ORCA_RELAY_EDGE_FRONT_DOOR_URLS: ' https://cn.relay.example.com , ' }).edge?.frontDoorUrls
    ).toEqual(new Set(['https://cn.relay.example.com']))
    for (const bad of [
      'https://cn.relay.example.com/x',
      'http://cn.relay.example.com',
      'https://edge.relay.example.com',
      'https://relay.example.com'
    ]) {
      expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_FRONT_DOOR_URLS: bad })).toThrow()
    }
  })

  it('loads the IP country table at boot, and fails the boot when it cannot', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge).not.toHaveProperty('ipCountry')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_IP_COUNTRY_DB: '' }).edge).not.toHaveProperty('ipCountry')
    const directory = mkdtempSync(join(tmpdir(), 'relay-ip-country-'))
    writeFileSync(join(directory, 'table.csv'), '192.0.2.0,192.0.2.255,HK\n')
    const edge = loadRelayConfig({ ...env, ORCA_RELAY_IP_COUNTRY_DB: join(directory, 'table.csv') }).edge
    expect(edge?.ipCountry?.country('192.0.2.9')).toBe('HK')
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_IP_COUNTRY_DB: join(directory, 'missing.csv') })).toThrow()
  })

  it('parses the export skip threshold, leaving the default when unset or empty', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge).not.toHaveProperty('exportSkipAfterMs')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_EXPORT_SKIP_AFTER_MS: '' }).edge).not.toHaveProperty(
      'exportSkipAfterMs'
    )
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_EXPORT_SKIP_AFTER_MS: '0' }).edge?.exportSkipAfterMs).toBe(0)
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_EXPORT_SKIP_AFTER_MS: '300000' }).edge?.exportSkipAfterMs).toBe(
      300_000
    )
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_EXPORT_SKIP_AFTER_MS: '-1' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_EXPORT_SKIP_AFTER_MS: '1.5' })).toThrow()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_EXPORT_SKIP_AFTER_MS: 'soon' })).toThrow()
  })

  it('turns the sticky edge check on only for ORCA_RELAY_EDGE_STICKY_VERIFY=1 (default off)', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge).not.toHaveProperty('stickyVerify')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_STICKY_VERIFY: '0' }).edge).not.toHaveProperty('stickyVerify')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_STICKY_VERIFY: '1' }).edge?.stickyVerify).toBe(true)
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_STICKY_VERIFY: 'yes' })).toThrow()
  })

  it('judges regionless asks from draining cells by host region only for ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT=1 (default off)', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge).not.toHaveProperty('regionlessDrainCohort')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT: '0' }).edge).not.toHaveProperty(
      'regionlessDrainCohort'
    )
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT: '1' }).edge?.regionlessDrainCohort).toBe(true)
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT: 'yes' })).toThrow()
  })

  it('judges regionless asks of hosts with no row or on general cells by region only for ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT=1 (default off)', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge).not.toHaveProperty('regionlessGeneralCohort')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT: '0' }).edge).not.toHaveProperty(
      'regionlessGeneralCohort'
    )
    expect(
      loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT: '1' }).edge?.regionlessGeneralCohort
    ).toBe(true)
    // Independent of the drain flag.
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT: '1' }).edge).not.toHaveProperty(
      'regionlessDrainCohort'
    )
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT: 'yes' })).toThrow()
  })

  it('stops /v1/resolve placing a host only for ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT=1 (default off)', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge).not.toHaveProperty('resolveNoPlacement')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT: '0' }).edge).not.toHaveProperty(
      'resolveNoPlacement'
    )
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT: '1' }).edge?.resolveNoPlacement).toBe(true)
    // Independent of the cohort flags.
    expect(loadRelayConfig({ ...env, ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT: '1' }).edge).not.toHaveProperty(
      'regionlessGeneralCohort'
    )
    // Without an edge there is no edge config, so the flag cannot apply.
    expect(loadRelayConfig({ ...directorEnvironment(), ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT: '1' }).edge).toBeUndefined()
    expect(() => loadRelayConfig({ ...env, ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT: 'yes' })).toThrow()
  })

  it('skips a load balancer hop before the ask country only for ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES (default none)', () => {
    const env = {
      ...directorEnvironment(),
      ORCA_RELAY_EDGE_CELL_URL: 'https://edge.relay.example.com',
      ORCA_RELAY_EDGE_ADMIN_SIGNING_KEY: 'edge-admin-key-with-at-least-32-bytes!!'
    }
    expect(loadRelayConfig(env).edge).not.toHaveProperty('ipCountryTrustedProxies')
    expect(loadRelayConfig({ ...env, ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES: '' }).edge).not.toHaveProperty(
      'ipCountryTrustedProxies'
    )
    expect(loadRelayConfig({ ...env, ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES: ' , ' }).edge).not.toHaveProperty(
      'ipCountryTrustedProxies'
    )
    expect(
      loadRelayConfig({ ...env, ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES: ' 198.51.100.250, 2001:DB8::FE ' }).edge
        ?.ipCountryTrustedProxies
    ).toEqual(new Set(['198.51.100.250', '2001:db8:0:0:0:0:0:fe']))
    for (const bad of ['lb.example.com', '198.51.100.250/32', '198.51.100.250:443', '198.51.100.256']) {
      expect(() => loadRelayConfig({ ...env, ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES: bad })).toThrow()
    }
  })
})
