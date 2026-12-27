// Temporary npm log management for manual agent CLI updates, respecting user npm logging policies.

import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { relativePathInsideRoot } from '../../shared/file-access/cross-platform-path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

const NPM_LOGS_DIR_ENV = /^npm_config_logs[-_]dir$/i
const NPM_LOGS_MAX_ENV = /^npm_config_logs[-_]max$/i
const NPM_LOGS_ENV = /^npm_config_logs[-_](?:dir|max)$/i
const NPM_STDERR_PROBE_ENV = /^npm_config_(?:logs[-_](?:dir|max)|loglevel|color)$/i
const NPM_USERCONFIG_ENV = /^npm_config_userconfig$/i
const NPM_GLOBALCONFIG_ENV = /^npm_config_globalconfig$/i
const NPM_PREFIX_ENV = /^npm_config_prefix$/i
const COMPLETE_LOG_PREFIX = 'A complete log of this run can be found in:'
const RM_OPTIONS = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 } as const

/** Where one update's npm runs log and the environment that sends them there; empty until its updater starts. */
export type NpmRunLogs = {
  /** Orca-owned temp folder (always removed when the update finishes). */
  dir?: string
  /** User-configured logs-dir observed read-only (never modified or deleted by Orca). */
  userDir?: string
  /** Log filenames already present in `userDir` before this update started. */
  existingLogs?: Set<string>
  env?: Record<string, string>
}

function readEnvValue(env: Record<string, string>, pattern: RegExp): string | null {
  let found: string | null = null
  for (const [key, value] of Object.entries(env)) {
    if (pattern.test(key) && value !== '') {
      found = value
    }
  }
  return found
}

function resolveUserHome(env: Record<string, string>): string {
  // Matches @npmcli/config: env.HOME wins over os.homedir() (USERPROFILE on Windows) when set.
  return (
    readEnvValue(env, process.platform === 'win32' ? /^HOME$/i : /^HOME$/) ??
    (process.platform === 'win32' ? readEnvValue(env, /^USERPROFILE$/i) : null) ??
    homedir()
  )
}

function expandNpmrcPath(raw: string, env: Record<string, string>, home: string): string {
  const expandedEnv = raw.replace(/\$\{([^}]+)\}/g, (token, name: string) => {
    if (env[name] !== undefined) {
      return env[name]
    }
    if (process.platform === 'win32') {
      const lower = name.toLowerCase()
      const hit = Object.entries(env).find(([k]) => k.toLowerCase() === lower)
      if (hit) {
        return hit[1]
      }
    }
    return token
  })
  if (expandedEnv === '~') {
    return home
  }
  if (expandedEnv.startsWith('~/') || expandedEnv.startsWith('~\\')) {
    return join(home, expandedEnv.slice(2))
  }
  return resolve(home, expandedEnv)
}

type NpmrcPolicy = {
  logsDir?: string | null
  logsMax?: string
  prefix?: string
  globalconfig?: string
}

async function readNpmrcPolicy(configPath: string): Promise<NpmrcPolicy> {
  const text = await readFile(configPath, 'utf8').catch(() => '')
  if (!text) {
    return {}
  }
  const policy: NpmrcPolicy = {}
  let inSection = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) {
      continue
    }
    if (line.startsWith('[')) {
      inSection = true
      continue
    }
    if (inSection) {
      continue
    }
    const match = /^(logs-dir|logs-max|prefix|globalconfig)\s*=\s*(.*)$/.exec(line)
    if (!match) {
      continue
    }
    const key = match[1]
    const rawValue = match[2].trim()
    const quoted = /^(['"])(.*?)\1(?:\s*[#;].*)?$/.exec(rawValue)
    const value = quoted ? quoted[2] : rawValue.replace(/[#;].*$/, '').trim()
    if (key === 'logs-dir') {
      // `logs-dir=null` explicitly resets a lower-precedence globalconfig value to null.
      policy.logsDir = value === 'null' ? null : value || undefined
    } else if (key === 'logs-max') {
      policy.logsMax = value || undefined
    } else if (key === 'prefix') {
      policy.prefix = value || undefined
    } else {
      policy.globalconfig = value || undefined
    }
  }
  return policy
}

async function readNpmLoggingPolicy(
  env: Record<string, string>
): Promise<{ hasPolicy: boolean; userDir?: string }> {
  const home = resolveUserHome(env)
  const envLogsDir = readEnvValue(env, NPM_LOGS_DIR_ENV)
  const envLogsMax = readEnvValue(env, NPM_LOGS_MAX_ENV)
  const rawUserConfig = readEnvValue(env, NPM_USERCONFIG_ENV)
  const userConfigPath = rawUserConfig
    ? expandNpmrcPath(rawUserConfig, env, home)
    : join(home, '.npmrc')
  const userRc = await readNpmrcPolicy(userConfigPath)
  const rawGlobalConfig = readEnvValue(env, NPM_GLOBALCONFIG_ENV) ?? userRc.globalconfig
  const rawPrefix = readEnvValue(env, NPM_PREFIX_ENV) ?? userRc.prefix
  const globalConfigPath = rawGlobalConfig
    ? expandNpmrcPath(rawGlobalConfig, env, home)
    : rawPrefix
      ? join(expandNpmrcPath(rawPrefix, env, home), 'etc', 'npmrc')
      : process.platform !== 'win32'
        ? '/etc/npmrc'
        : null
  const globalRc = globalConfigPath ? await readNpmrcPolicy(globalConfigPath) : {}

  const logsDir =
    envLogsDir !== null
      ? envLogsDir === 'null'
        ? null
        : envLogsDir
      : userRc.logsDir !== undefined
        ? userRc.logsDir
        : (globalRc.logsDir ?? null)
  const logsMax = envLogsMax ?? userRc.logsMax ?? globalRc.logsMax
  if (!logsDir && !logsMax) {
    return { hasPolicy: false }
  }
  const logsDisabled = logsMax !== undefined && Number(logsMax) === 0
  const userDir = logsDir && !logsDisabled ? expandNpmrcPath(logsDir, env, home) : undefined
  return { hasPolicy: true, userDir }
}

/**
 * Env for Orca's own read-only npm probes. Always points `npm_config_logs_dir` to an Orca-owned
 * empty folder so npm's `#cleanLogs` at `logs-max=0` never deletes files from `~/.npm/_logs` or a
 * user's configured `logs-dir`.
 */
export function probeNpmEnv(
  env: Record<string, string>,
  probeLogsDir: string,
  options?: { disableLogs?: boolean; stderrMode?: boolean }
): Record<string, string> {
  const stripPattern = options?.stderrMode ? NPM_STDERR_PROBE_ENV : NPM_LOGS_ENV
  const rest = Object.entries(env).filter(([key]) => !stripPattern.test(key))
  return {
    ...Object.fromEntries(rest),
    npm_config_logs_dir: probeLogsDir,
    ...(options?.disableLogs ? { npm_config_logs_max: '0' } : {}),
    ...(options?.stderrMode ? { npm_config_loglevel: 'error', npm_config_color: 'false' } : {})
  }
}

/** Runs `fn` with an isolated Orca-owned temp folder for npm probes and deletes it afterwards. */
export async function withTempProbeDir<T>(
  baseDir: string | undefined,
  fn: (probeDir: string) => Promise<T>
): Promise<T> {
  const probeDir = baseDir
    ? await mkdtemp(join(baseDir, 'probe-')).catch(() => mkdtemp(join(tmpdir(), 'orca-npm-probe-')))
    : await mkdtemp(join(tmpdir(), 'orca-npm-probe-'))
  try {
    return await fn(probeDir)
  } finally {
    await rm(probeDir, RM_OPTIONS).catch(() => {})
  }
}

/**
 * The updater's `env`, sending npm (8.19+) logs to a temporary folder cleaned up when the update
 * finishes unless the user already configured an npm logging policy.
 */
export async function watchNpmRuns(
  logs: NpmRunLogs | null,
  agent: AgentCliUpdateAgent,
  env: Record<string, string>
): Promise<Record<string, string>> {
  if (!logs) {
    return env
  }
  try {
    const policy = await readNpmLoggingPolicy(env)
    if (policy.hasPolicy) {
      logs.env = env
      if (policy.userDir) {
        logs.userDir = policy.userDir
        const existing = await readdir(policy.userDir).catch(() => [])
        logs.existingLogs = new Set(existing.filter((name) => name.endsWith('.log')))
      }
      return env
    }
    const dir = join(getProfileUserDataPath(), 'agent-cli-update-npm-logs', agent)
    await rm(dir, RM_OPTIONS)
    await mkdir(dir, { recursive: true })
    // Drop any empty case-variant logs-dir key so Windows/npm doesn't see competing copies.
    const rest = Object.entries(env).filter(([key]) => !NPM_LOGS_DIR_ENV.test(key))
    logs.dir = dir
    logs.env = { ...Object.fromEntries(rest), npm_config_logs_dir: dir }
    return logs.env
  } catch {
    logs.env = env
    return env
  }
}

/** Removes Orca's temporary npm log folder for this update, never touching a user-configured logs-dir. */
export async function cleanupNpmRunLogs(logs: NpmRunLogs): Promise<void> {
  if (!logs.dir) {
    return
  }
  const dir = logs.dir
  logs.dir = undefined
  await rm(dir, RM_OPTIONS).catch(() => {})
}

function isInsideTempDir(candidate: string, dir: string, realDir: string): boolean {
  return (
    relativePathInsideRoot(dir, candidate) !== null ||
    (realDir !== dir && relativePathInsideRoot(realDir, candidate) !== null)
  )
}

/** Strips npm's "A complete log..." lines when they point inside Orca's soon-to-be-deleted temp dir. */
export function stripTempLogPointerLines(lines: string[], dir: string, realDir: string): string[] {
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const bare = lines[i].replace(/^\s*npm (?:error|ERR!) /, '')
    if (bare.startsWith(COMPLETE_LOG_PREFIX)) {
      const inlinePath = bare.slice(COMPLETE_LOG_PREFIX.length).trim()
      if (inlinePath) {
        if (isInsideTempDir(inlinePath, dir, realDir)) {
          continue
        }
      } else if (i + 1 < lines.length) {
        const nextPath = lines[i + 1].replace(/^\s*npm (?:error|ERR!) /, '').trim()
        if (nextPath && isInsideTempDir(nextPath, dir, realDir)) {
          i++
          continue
        }
      }
    }
    kept.push(lines[i])
  }
  while (kept.at(-1) === '') {
    kept.pop()
  }
  return kept
}

/** Strips pointers to Orca's temporary npm log folder from plain updater output before showing it. */
export async function stripNpmTempLogPointers(text: string, dir?: string): Promise<string> {
  if (!dir || !text || !text.includes(COMPLETE_LOG_PREFIX)) {
    return text
  }
  const realDir = await realpath(dir).catch(() => dir)
  return stripTempLogPointerLines(text.split(/\r?\n/), dir, realDir).join('\n').trim()
}
