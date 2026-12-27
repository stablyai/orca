import type pg from 'pg'
import type { RelayLockOptions } from './database.js'

export function setLocalLockTimeout(milliseconds: number): string {
  if (!Number.isInteger(milliseconds) || milliseconds < 1) {
    throw new Error('invalid_lock_timeout')
  }
  return `SET LOCAL lock_timeout = '${milliseconds}ms'`
}

export function lockedStatement(sql: string, options: RelayLockOptions): string {
  if (options.lockClauseInStatement) {
    return sql
  }
  return `${sql} FOR UPDATE${options.failIfUnavailable ? ' NOWAIT' : ''}`
}

export function postgresSql(sql: string): string {
  let index = 0
  return sql.replace(/\?/g, () => `$${++index}`)
}

export function returnsRows(sql: string): boolean {
  return /^\s*(select|with)/i.test(sql) || /returning/i.test(sql)
}

// Literals for a simple-query message, which carries no bind parameters. Only safe
// integers and strings: anything else is a caller bug, not something to stringify.
export function inlinePostgresParameters(
  sql: string,
  params: unknown[],
  client: pg.PoolClient
): string {
  let index = 0
  const inlined = sql.replace(/\?/g, () => {
    const value = params[index++]
    if (typeof value === 'number' && Number.isSafeInteger(value)) {
      return String(value)
    }
    if (typeof value === 'string') {
      return client.escapeLiteral(value)
    }
    throw new Error('unsupported_inline_parameter')
  })
  if (index !== params.length) {
    throw new Error('inline_parameter_count_mismatch')
  }
  return inlined
}
