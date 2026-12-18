import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { DsnRef } from '../hub/schema'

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

export function readEnvFileDsn(contents: string, key: string): string | undefined {
  const match = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*?)\\s*$`, 'm').exec(contents)
  return match?.[1].replace(/^(["'])(.*)\1$/, '$2') || undefined
}

async function readKeychainDsn(service: string, account?: string): Promise<string | undefined> {
  if (process.platform !== 'darwin') {
    return undefined
  }
  const result = await runProcess({
    program: '/usr/bin/security',
    args: ['find-generic-password', '-s', service, ...(account ? ['-a', account] : []), '-w'],
    timeoutMs: 5000
  })
  return result.code === 0 ? result.stdout.trim() || undefined : undefined
}

/** No fallback: a guessed DSN could read another project's database. */
export async function resolveDsn(ref: DsnRef, env: NodeJS.ProcessEnv = process.env) {
  let dsn: string | undefined
  let source: string
  if ('env' in ref) {
    source = `env var ${ref.env}`
    dsn = env[ref.env]?.trim()
  } else if ('keychain' in ref) {
    source = `keychain item ${ref.keychain.service}`
    dsn = await readKeychainDsn(ref.keychain.service, ref.keychain.account)
  } else {
    source = `key ${ref.key} of ${ref.envFile}`
    dsn = readEnvFileDsn(await readFile(ref.envFile, 'utf8').catch(() => ''), ref.key)
  }
  if (!dsn) {
    throw new Error(`No Postgres DSN in ${source}`)
  }
  return dsn
}
