import type { DsnRef } from '../hub/schema'
import { resolveSecret } from '../secrets/secret-store'

export type PgConnection =
  | { connectionString: string }
  | { host?: string; port?: number; user?: string; password?: string; database?: string }

// node-postgres only reads URLs; the engine also writes libpq `key=value` strings.
export function parseFactoryDsn(dsn: string): PgConnection {
  const value = dsn.trim()
  if (/^postgres(ql)?:\/\//i.test(value)) {
    return { connectionString: value }
  }
  const pairs = new Map<string, string>()
  const pattern = /\s*(\w+)\s*=\s*(?:'((?:\\.|[^'\\])*)'|([^\s']+))(?:\s+|$)/y
  while (pattern.lastIndex < value.length) {
    const match = pattern.exec(value)
    if (!match) {
      // The DSN may hold a password, so it never appears in the message.
      throw new Error('Unreadable Postgres connection string')
    }
    pairs.set(match[1], match[2]?.replace(/\\(.)/g, '$1') ?? match[3])
  }
  const port = pairs.get('port')
  return {
    host: pairs.get('host'),
    port: port ? Number(port) : undefined,
    user: pairs.get('user'),
    password: pairs.get('password'),
    database: pairs.get('dbname')
  }
}

/** No guessed default: it could read another project's database. */
export function resolveDsn(ref: DsnRef, env: NodeJS.ProcessEnv = process.env) {
  return resolveSecret(ref, 'Postgres DSN', { env })
}
