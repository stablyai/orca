import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type CopilotCliUserRead = {
  /** Matching CLI cache entry, or null when that login has none. */
  payload: unknown | null
  /** Login from config.json. Null when that file names no login, including when it cannot be read. */
  configLogin: string | null
}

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

/** Picks the configured Copilot CLI login. Allowance is the fallback only when no login is set. */
export function selectCopilotCliUserPayload(cache: unknown, login: string | null): unknown {
  if (!isRecord(cache) || !isRecord(cache.copilotUserCache)) {
    return null
  }
  const entries = Object.values(cache.copilotUserCache).flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry.response)) {
      return []
    }
    const retrievedAt = typeof entry.retrievedAt === 'string' ? Date.parse(entry.retrievedAt) : 0
    const entryLogin = typeof entry.response.login === 'string' ? entry.response.login : null
    return [{ response: entry.response, login: entryLogin, retrievedAt }]
  })
  if (login) {
    return entries.find((entry) => entry.login === login)?.response ?? null
  }
  return (
    entries
      .filter((entry) => premiumEntitlement(entry.response) > 0)
      .sort((left, right) => right.retrievedAt - left.retrievedAt)[0]?.response ?? null
  )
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

function parseJsonObject(text: string): unknown {
  const start = text.indexOf('{')
  if (start === -1) {
    return null
  }
  try {
    return JSON.parse(text.slice(start))
  } catch {
    return null
  }
}

/** Login and plan only. The quota fetch uses the same files and still omits tokens. */
export async function readCopilotCliAccount(): Promise<{
  signedIn: boolean
  login: string | null
  planType: string | null
}> {
  const [cacheText, configText] = await Promise.all([
    readFile(join(copilotCacheHome(), 'copilot-user-cache.json'), 'utf8').catch(() => ''),
    readFile(join(copilotConfigHome(), 'config.json'), 'utf8').catch(() => '')
  ])
  return copilotAccountFromFiles(parseJsonObject(configText), parseJsonObject(cacheText))
}

/** The CLI user cache, not `gh`, because those can be different GitHub accounts. */
export async function readCopilotCliUser(): Promise<CopilotCliUserRead | null> {
  const [cacheText, configText] = await Promise.all([
    readFile(join(copilotCacheHome(), 'copilot-user-cache.json'), 'utf8').catch(() => ''),
    readFile(join(copilotConfigHome(), 'config.json'), 'utf8').catch(() => '')
  ])
  const configLogin = loginFromConfig(parseJsonObject(configText))
  const payload = selectCopilotCliUserPayload(parseJsonObject(cacheText), configLogin)
  if (!payload && configLogin === null) {
    return null
  }
  return { payload: payload ?? null, configLogin }
}
