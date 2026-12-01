import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  CopilotAccountStatus,
  CopilotConfigRead
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type CopilotCliUserRead = {
  /** Matching CLI cache entry. Null when that login has none. */
  payload: unknown
  /** Login from config.json when the read finished. Null when that file names no login. */
  configLogin: string | null
  /** When the CLI stored this cache entry, in ms. Null when the entry has no usable time. */
  retrievedAt: number | null
  /** A read or parse failure is not "no login". Callers must not fall through on those. */
  configRead: CopilotConfigRead
}

type CacheEntry = {
  response: unknown
  login: string | null
  sortAt: number
  retrievedAt: number | null
}

type TextRead =
  | { kind: 'missing' }
  | { kind: 'read-error'; code: string }
  | { kind: 'text'; text: string }

type JsonRead =
  | { kind: 'missing' }
  | { kind: 'read-error'; code: string }
  | { kind: 'parse-error' }
  | { kind: 'ok'; value: unknown }

const CONFIG_PARSE_ERROR = 'Copilot config.json could not be parsed'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function premiumEntitlement(payload: unknown): number {
  if (!isRecord(payload) || !isRecord(payload.quota_snapshots)) {
    return 0
  }
  const premium = payload.quota_snapshots.premium_interactions
  if (!isRecord(premium) || typeof premium.entitlement !== 'number') {
    return 0
  }
  return premium.entitlement
}

export function copilotConfigHome(): string {
  const override = process.env.COPILOT_HOME?.trim()
  return override ? override : join(homedir(), '.copilot')
}

export function copilotCacheHome(): string {
  const override = process.env.COPILOT_CACHE_HOME?.trim()
  if (override) {
    return override
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA?.trim()
    return join(local || join(homedir(), 'AppData', 'Local'), 'copilot')
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Caches', 'copilot')
  }
  const xdg = process.env.XDG_CACHE_HOME?.trim()
  return join(xdg || join(homedir(), '.cache'), 'copilot')
}

function cacheEntries(cache: unknown): CacheEntry[] {
  if (!isRecord(cache) || !isRecord(cache.copilotUserCache)) {
    return []
  }
  return Object.values(cache.copilotUserCache).flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry.response)) {
      return []
    }
    const parsed =
      typeof entry.retrievedAt === 'string' ? Date.parse(entry.retrievedAt) : Number.NaN
    const retrievedAt = Number.isFinite(parsed) ? parsed : null
    const entryLogin = typeof entry.response.login === 'string' ? entry.response.login : null
    return [
      {
        response: entry.response,
        login: entryLogin,
        sortAt: retrievedAt ?? 0,
        retrievedAt
      }
    ]
  })
}

/** The selected entry keeps its stored time. An unparseable time sorts last and is not an observation. */
function selectCopilotCliUserEntry(
  cache: unknown,
  login: string | null
): { response: unknown; retrievedAt: number | null } {
  const entries = cacheEntries(cache)
  if (login) {
    const found = entries.find((entry) => entry.login === login)
    return found
      ? { response: found.response, retrievedAt: found.retrievedAt }
      : { response: null, retrievedAt: null }
  }
  const newest = entries
    .filter((entry) => premiumEntitlement(entry.response) > 0)
    .sort((left, right) => right.sortAt - left.sortAt)[0]
  return newest
    ? { response: newest.response, retrievedAt: newest.retrievedAt }
    : { response: null, retrievedAt: null }
}

/** Picks the configured Copilot CLI login. Allowance is the fallback only when no login is set. */
export function selectCopilotCliUserPayload(cache: unknown, login: string | null): unknown {
  return selectCopilotCliUserEntry(cache, login).response ?? null
}

export function copilotAccountFromFiles(
  config: unknown,
  cache: unknown
): { signedIn: boolean; login: string | null; planType: string | null } {
  // Sign-in is config.json only. A cache payload can belong to a previous login and is not an account.
  const configLogin = loginFromConfig(config)
  const payload = selectCopilotCliUserPayload(cache, configLogin)
  const planType =
    configLogin && isRecord(payload) && typeof payload.copilot_plan === 'string'
      ? payload.copilot_plan
      : null
  return { signedIn: configLogin !== null, login: configLogin, planType }
}

function loginFromConfig(config: unknown): string | null {
  if (!isRecord(config) || !isRecord(config.lastLoggedInUser)) {
    return null
  }
  return typeof config.lastLoggedInUser.login === 'string' ? config.lastLoggedInUser.login : null
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    if (typeof code === 'string' && code) {
      return code
    }
  }
  return 'unknown'
}

async function readTextFile(path: string): Promise<TextRead> {
  try {
    return { kind: 'text', text: await readFile(path, 'utf8') }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { kind: 'missing' }
    }
    return { kind: 'read-error', code: errorCode(error) }
  }
}

/**
 * Missing is not a parse failure. The whole file must be one JSON object.
 * Copilot CLI config.json in this repo is strict JSON, so a prefix is not a comment.
 */
function parseJsonObject(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? { ok: true, value } : { ok: false }
  } catch {
    return { ok: false }
  }
}

async function readJsonFile(path: string): Promise<JsonRead> {
  const read = await readTextFile(path)
  if (read.kind !== 'text') {
    return read
  }
  const parsed = parseJsonObject(read.text)
  return parsed.ok ? { kind: 'ok', value: parsed.value } : { kind: 'parse-error' }
}

function failedAccount(
  configRead: Exclude<CopilotConfigRead, 'ok'>,
  error: string
): CopilotAccountStatus {
  return { signedIn: false, login: null, planType: null, error, configRead }
}

function configReadError(code: string): string {
  return `Copilot config.json could not be read (${code})`
}

/** Login and plan only. The quota fetch uses the same files and still omits tokens. */
export async function readCopilotCliAccount(): Promise<CopilotAccountStatus> {
  const [cache, config] = await Promise.all([
    readJsonFile(join(copilotCacheHome(), 'copilot-user-cache.json')),
    readJsonFile(join(copilotConfigHome(), 'config.json'))
  ])
  if (config.kind === 'read-error') {
    return failedAccount('read-error', configReadError(config.code))
  }
  if (config.kind === 'parse-error') {
    return failedAccount('parse-error', CONFIG_PARSE_ERROR)
  }
  return {
    ...copilotAccountFromFiles(
      config.kind === 'ok' ? config.value : null,
      cache.kind === 'ok' ? cache.value : null
    ),
    error: null,
    configRead: 'ok'
  }
}

/** The CLI user cache, not `gh`, because those can be different GitHub accounts. */
export async function readCopilotCliUser(): Promise<CopilotCliUserRead | null> {
  const [cache, config] = await Promise.all([
    readJsonFile(join(copilotCacheHome(), 'copilot-user-cache.json')),
    readJsonFile(join(copilotConfigHome(), 'config.json'))
  ])
  if (config.kind === 'read-error' || config.kind === 'parse-error') {
    return {
      payload: null,
      configLogin: null,
      retrievedAt: null,
      configRead: config.kind
    }
  }
  const configLogin = loginFromConfig(config.kind === 'ok' ? config.value : null)
  const selected = selectCopilotCliUserEntry(cache.kind === 'ok' ? cache.value : null, configLogin)
  if ((selected.response === null || selected.response === undefined) && configLogin === null) {
    return null
  }
  return {
    payload: selected.response,
    configLogin,
    retrievedAt: selected.retrievedAt,
    configRead: 'ok'
  }
}
