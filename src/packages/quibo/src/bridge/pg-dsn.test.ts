import { describe, expect, it } from 'vitest'
import { parseFactoryDsn, readEnvFileDsn } from './pg-dsn'

describe('factory DSN', () => {
  it('reads libpq key=value strings, including quoted values', () => {
    expect(parseFactoryDsn('dbname=factory user=factory host=127.0.0.1 port=5432')).toEqual({
      database: 'factory',
      user: 'factory',
      host: '127.0.0.1',
      port: 5432
    })
    expect(parseFactoryDsn("password='a b\\'c' dbname=x")).toMatchObject({ password: "a b'c" })
  })

  it('never echoes an unreadable string back', () => {
    expect(() => parseFactoryDsn("password='s3cret dbname=x")).toThrow(
      /^Unreadable Postgres connection string$/
    )
  })

  it('takes the factory key from an env file before the generic one', () => {
    const file = 'DATABASE_URL=postgres://other\nexport LH_FACTORY_DB="dbname=factory"\n'
    expect(readEnvFileDsn(file)).toBe('dbname=factory')
  })
})
