import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { EngineError, type EngineConfig } from '../contracts'

export const ENV_KEYS = {
  dsn: 'QUIBO_ENGINE_DSN',
  centralDsn: 'QUIBO_ENGINE_CENTRAL_DSN',
  token: 'QUIBO_ENGINE_TOKEN',
  host: 'QUIBO_ENGINE_HOST',
  port: 'QUIBO_ENGINE_PORT',
  runner: 'QUIBO_ENGINE_RUNNER',
  secretNames: 'QUIBO_ENGINE_SECRET_NAMES',
  options: 'QUIBO_ENGINE_OPTIONS',
  vaultKey: 'QUIBO_ENGINE_VAULT_KEY'
} as const

export const DEFAULT_PORT = 7741

const RESERVED_KEYS = new Set<string>(Object.values(ENV_KEYS))
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Keys the engine does not read itself, such as ORCA_USER_DATA_PATH, belong to the programs it runs. */
export function passthroughEnv(env: ServiceEnv): ServiceEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !RESERVED_KEYS.has(key) && ENV_NAME.test(key))
  )
}

export type ServiceEnv = Record<string, string>

/** Refuses a file other users could read or swap, since it holds the DSNs and the token. */
export function readEnvFile(file: string): ServiceEnv {
  const stats = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stats) {
    throw new EngineError('not-found', `No env file at ${file}`)
  }
  if (!stats.isFile()) {
    throw new EngineError('invalid', `${file} must be a regular file`)
  }
  if (process.platform !== 'win32') {
    if ((stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) {
      throw new EngineError('forbidden', `${file} must be owned by you with mode 600`)
    }
  }
  const env: ServiceEnv = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (!line.startsWith('#') && separator > 0) {
      env[line.slice(0, separator)] = line.slice(separator + 1)
    }
  }
  return env
}

/** Atomic, and never readable by others, not even while being written. */
export function writeOwnerOnlyFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  fs.writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' })
  fs.renameSync(temporary, file)
}

export function writeEnvFile(file: string, env: ServiceEnv): void {
  const lines = Object.entries(env).map(([key, value]) => {
    if (/[\r\n]/.test(value)) {
      throw new EngineError('invalid', `${key} cannot contain a line break`)
    }
    return `${key}=${value}\n`
  })
  writeOwnerOnlyFile(file, lines.join(''))
}

const optionsSchema = z.record(z.string(), z.unknown())

const envSchema = z.object({
  [ENV_KEYS.dsn]: z.string().min(1),
  [ENV_KEYS.centralDsn]: z.string().optional(),
  [ENV_KEYS.host]: z.string().min(1).default('127.0.0.1'),
  [ENV_KEYS.port]: z.coerce.number().int().min(0).max(65535).default(DEFAULT_PORT),
  [ENV_KEYS.runner]: z.enum(['fake', 'orca', 'herdr']).default('orca'),
  [ENV_KEYS.secretNames]: z.string().optional(),
  [ENV_KEYS.options]: z.string().default('{}'),
  [ENV_KEYS.vaultKey]: z.string().optional()
})

/** The host (localhost or Tailscale) is enforced by the API, the database name by the database. */
export function engineConfigFromEnv(
  env: ServiceEnv,
  defaultOrcaStateDir: string
): { config: EngineConfig; secretNames: string[] } {
  if (!env[ENV_KEYS.dsn]) {
    throw new EngineError('invalid', `env file: ${ENV_KEYS.dsn} is required`)
  }
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    throw new EngineError('invalid', `env file: ${z.prettifyError(parsed.error)}`)
  }
  let options: Record<string, unknown>
  try {
    options = optionsSchema.parse(JSON.parse(parsed.data[ENV_KEYS.options]))
  } catch {
    throw new EngineError('invalid', `${ENV_KEYS.options} must be a JSON object`)
  }
  const runner = parsed.data[ENV_KEYS.runner]
  if (runner === 'orca') {
    options.orcaRunner ??= { stateDir: defaultOrcaStateDir }
  }
  if (runner === 'herdr') {
    options.herdrRunner ??= {
      stateDir: path.join(path.dirname(defaultOrcaStateDir), 'herdr-runner')
    }
  }
  const secretNames = (parsed.data[ENV_KEYS.secretNames] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  return {
    config: {
      dsn: parsed.data[ENV_KEYS.dsn],
      centralDsn: parsed.data[ENV_KEYS.centralDsn] || undefined,
      host: parsed.data[ENV_KEYS.host],
      port: parsed.data[ENV_KEYS.port],
      runner,
      options
    },
    secretNames
  }
}
