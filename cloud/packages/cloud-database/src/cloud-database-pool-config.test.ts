import { describe, expect, it } from 'vitest'
import { postgresPoolConfig } from './cloud-database.js'

const DATABASE_URL = 'postgres://user:pass@127.0.0.1:5432/orca_test'

describe('postgresPoolConfig', () => {
  it('gives the connector a 10 s connection wait while keeping default pool max at 10', () => {
    const config = postgresPoolConfig({
      service: 'connector',
      databaseUrl: DATABASE_URL,
      applicationName: 'orca-connector'
    })

    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 5432,
      database: 'orca_test',
      user: 'user',
      application_name: 'orca-connector',
      max: 10,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 5_000,
      lock_timeout: 1_000,
      idle_in_transaction_session_timeout: 5_000
    })
    expect(config.connectionString).toBeUndefined()
    expect(config.options).toContain('idle_session_timeout=60000')
  })

  it('preserves URL options while appending idle_session_timeout on writable pools', () => {
    const config = postgresPoolConfig({
      service: 'push',
      databaseUrl: `${DATABASE_URL}?options=-c%20search_path%3Dpublic`
    })
    expect(config.connectionString).toBeUndefined()
    expect(config.options).toContain('-c search_path=public')
    expect(config.options).toContain('-c idle_session_timeout=60000')
  })

  it('keeps an explicit connector poolMax (such as hooks) while applying the 10 s wait', () => {
    const hooksConfig = postgresPoolConfig({
      service: 'connector',
      databaseUrl: DATABASE_URL,
      poolMax: 1,
      applicationName: 'orca-connector'
    })
    expect(hooksConfig.max).toBe(1)
    expect(hooksConfig.connectionTimeoutMillis).toBe(10_000)

    const readOnlyConfig = postgresPoolConfig({
      service: 'connector',
      databaseUrl: DATABASE_URL,
      readOnly: true
    })
    expect(readOnlyConfig.connectionString).toBeUndefined()
    expect(readOnlyConfig.options).toContain('default_transaction_read_only=on')
    expect(readOnlyConfig.connectionTimeoutMillis).toBe(10_000)
    expect(readOnlyConfig.max).toBe(10)
  })

  it('keeps push and other services at the 2 s wait and their default or configured pools', () => {
    const pushDefault = postgresPoolConfig({
      service: 'push',
      databaseUrl: DATABASE_URL,
      applicationName: 'orca-push'
    })
    expect(pushDefault.max).toBe(10)
    expect(pushDefault.connectionTimeoutMillis).toBe(2_000)

    const pushConfigured = postgresPoolConfig({
      service: 'push',
      databaseUrl: DATABASE_URL,
      poolMax: 6
    })
    expect(pushConfigured.max).toBe(6)
    expect(pushConfigured.connectionTimeoutMillis).toBe(2_000)

    const authDefault = postgresPoolConfig({
      service: 'auth',
      databaseUrl: DATABASE_URL
    })
    expect(authDefault.max).toBe(10)
    expect(authDefault.connectionTimeoutMillis).toBe(2_000)
  })

  it('honors an explicit per-service connectionTimeoutMs override', () => {
    const customPush = postgresPoolConfig({
      service: 'push',
      databaseUrl: DATABASE_URL,
      connectionTimeoutMs: 4_000
    })
    expect(customPush.connectionTimeoutMillis).toBe(4_000)

    const customConnector = postgresPoolConfig({
      service: 'connector',
      databaseUrl: DATABASE_URL,
      connectionTimeoutMs: 3_000
    })
    expect(customConnector.connectionTimeoutMillis).toBe(3_000)
  })
})
