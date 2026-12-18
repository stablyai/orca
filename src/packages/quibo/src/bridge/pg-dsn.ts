import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'

export const DEFAULT_FACTORY_DSN = 'postgresql://factory@127.0.0.1:5432/factory?connect_timeout=1'

const KEYCHAIN_SERVICE = 'quibo-factory-dsn'
const DSN_KEYS = ['LH_FACTORY_DB', 'DATABASE_URL']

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

export function readEnvFileDsn(contents: string): string | undefined {
  for (const key of DSN_KEYS) {
    const match = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*?)\\s*$`, 'm').exec(contents)
    const value = match?.[1].replace(/^(["'])(.*)\1$/, '$2')
    if (value) {
      return value
    }
  }
  return undefined
}

async function readKeychainDsn(): Promise<string | undefined> {
  if (process.platform !== 'darwin') {
    return undefined
  }
  const result = await runProcess({
    program: '/usr/bin/security',
    args: ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'],
    timeoutMs: 5000
  })
  return result.code === 0 ? result.stdout.trim() || undefined : undefined
}

export async function resolveFactoryDsn(options: {
  dsn?: string
  env?: NodeJS.ProcessEnv
  envFile?: string
}): Promise<string> {
  const env = options.env ?? process.env
  if (options.dsn) {
    return options.dsn
  }
  const fromEnv = DSN_KEYS.map((key) => env[key]?.trim()).find(Boolean)
  if (fromEnv) {
    return fromEnv
  }
  if (options.envFile) {
    const contents = await readFile(options.envFile, 'utf8').catch(() => '')
    const fromFile = readEnvFileDsn(contents)
    if (fromFile) {
      return fromFile
    }
  }
  return (await readKeychainDsn()) ?? DEFAULT_FACTORY_DSN
}
