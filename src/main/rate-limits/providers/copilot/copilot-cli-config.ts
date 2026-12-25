import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { defaultAgentHomeDir } from '../../../../shared/app-profiles/app-profile-homes'
import { isAbsolute, join } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import * as z from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import {
  copilotUserResponseSchema,
  parseCopilotResetAt,
  type CopilotUserResponse
} from './copilot-usage-mapping'

// Discard cached snapshots older than 7 days or past their quota reset so stale allowance never shows as live.
export const MAX_COPILOT_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000

export type CopilotCliLogin = {
  login: string
  /** Normalized hostname, e.g. `github.com` or `ghe.example.com`. */
  host: string
}

export type CopilotCliCacheReading = {
  response: CopilotUserResponse
  retrievedAtMs: number
}

const copilotUserEntrySchema = lazyZodSchema(() =>
  z.object({
    login: z.string().trim().min(1),
    host: z.string().trim().min(1).optional()
  })
)

const copilotConfigSchema = lazyZodSchema(() =>
  z.object({
    lastLoggedInUser: copilotUserEntrySchema.optional(),
    loggedInUsers: z.array(copilotUserEntrySchema).optional(),
    logged_in_users: z.array(copilotUserEntrySchema).optional()
  })
)

const copilotUserCacheFileSchema = lazyZodSchema(() =>
  z.object({
    copilotUserCache: z.record(
      z.string(),
      z.object({
        retrievedAt: z.string().optional(),
        response: copilotUserResponseSchema
      })
    )
  })
)

export function normalizeGitHubHost(rawHost: string | null | undefined): string {
  const trimmed = rawHost?.trim()
  if (!trimmed) {
    return 'github.com'
  }
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
    return parsed.hostname.toLowerCase() || 'github.com'
  } catch {
    return 'github.com'
  }
}

export function resolveCopilotConfigPaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const fromEnv = env.COPILOT_HOME?.trim()
  if (fromEnv && isAbsolute(fromEnv)) {
    return [join(fromEnv, 'config.json')]
  }
  const paths = [join(defaultAgentHomeDir('COPILOT_HOME', '.copilot'), 'config.json')]
  if (platform === 'linux') {
    const xdgConfig = env.XDG_CONFIG_HOME?.trim()
    if (xdgConfig && isAbsolute(xdgConfig)) {
      paths.push(join(xdgConfig, 'copilot', 'config.json'))
    }
  }
  return paths
}

export function resolveCopilotUserCachePaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const paths: string[] = []
  const fromEnv = env.COPILOT_HOME?.trim()
  if (fromEnv && isAbsolute(fromEnv)) {
    paths.push(join(fromEnv, 'copilot-user-cache.json'))
  }
  if (platform === 'darwin') {
    paths.push(join(homedir(), 'Library', 'Caches', 'copilot', 'copilot-user-cache.json'))
  } else if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local')
    paths.push(join(localAppData, 'copilot', 'copilot-user-cache.json'))
  } else {
    const xdgCache = env.XDG_CACHE_HOME?.trim()
    const cacheRoot = xdgCache && isAbsolute(xdgCache) ? xdgCache : join(homedir(), '.cache')
    paths.push(join(cacheRoot, 'copilot', 'copilot-user-cache.json'))
  }
  return paths
}

function parseJsoncRecord(raw: string): unknown {
  const errors: { error: number; offset: number; length: number }[] = []
  const parsed: unknown = parseJsonc(withoutByteOrderMark(raw), errors, {
    allowTrailingComma: true
  })
  return errors.length === 0 ? parsed : null
}

function cacheEntryMatchesHost(response: CopilotUserResponse, expectedHost: string): boolean {
  const apiUrl = response.endpoints?.api?.trim()
  if (!apiUrl) {
    return true
  }
  const apiHost = normalizeGitHubHost(apiUrl)
  if (expectedHost === 'github.com') {
    return (
      apiHost === 'githubcopilot.com' ||
      apiHost.endsWith('.githubcopilot.com') ||
      apiHost === 'github.com' ||
      apiHost.endsWith('.github.com')
    )
  }
  return apiHost === expectedHost || apiHost.endsWith(`.${expectedHost}`)
}

/** Reads one candidate file's text; null when it is absent or unreadable. */
export type CopilotCliTextReader = (path: string) => Promise<string | null>

const readHostText: CopilotCliTextReader = (path) => readFile(path, 'utf8').catch(() => null)

/** Read only the non-secret logged-in user metadata from Copilot CLI's config.json. */
export async function readCopilotCliLogin(
  configPaths: string | readonly string[] = resolveCopilotConfigPaths()
): Promise<CopilotCliLogin | null> {
  const candidates = typeof configPaths === 'string' ? [configPaths] : configPaths
  for (const configPath of candidates) {
    const raw = await readHostText(configPath)
    if (raw === null) {
      continue
    }
    const parsed = copilotConfigSchema.safeParse(parseJsoncRecord(raw))
    if (!parsed.success) {
      continue
    }
    const user =
      parsed.data.lastLoggedInUser ??
      parsed.data.loggedInUsers?.[0] ??
      parsed.data.logged_in_users?.[0]
    if (user) {
      return {
        login: user.login,
        host: normalizeGitHubHost(user.host)
      }
    }
  }
  return null
}

/** Read Copilot CLI's own fresh cached `/copilot_internal/user` snapshot, filtered by login and host. */
export async function readCopilotCliUserCache(
  expectedLogin: string | null,
  options: {
    expectedHost?: string | null
    cachePaths?: readonly string[]
    nowMs?: number
    readText?: CopilotCliTextReader
  } = {}
): Promise<CopilotCliCacheReading | null> {
  const targetLogin = expectedLogin?.trim().toLowerCase() ?? null
  const targetHost = options.expectedHost ? normalizeGitHubHost(options.expectedHost) : null
  const cachePaths = options.cachePaths ?? resolveCopilotUserCachePaths()
  const nowMs = options.nowMs ?? Date.now()
  let newest: CopilotCliCacheReading | null = null
  const seenLogins = new Set<string>()
  const readText = options.readText ?? readHostText
  for (const cachePath of cachePaths) {
    const raw = await readText(cachePath)
    if (raw === null) {
      continue
    }
    const parsed = copilotUserCacheFileSchema.safeParse(parseJsoncRecord(raw))
    if (!parsed.success) {
      continue
    }
    for (const entry of Object.values(parsed.data.copilotUserCache)) {
      const login = entry.response.login?.trim().toLowerCase()
      if (!login) {
        continue
      }
      if (targetLogin !== null && login !== targetLogin) {
        continue
      }
      if (targetHost !== null && !cacheEntryMatchesHost(entry.response, targetHost)) {
        continue
      }
      seenLogins.add(login)
      const retrievedAtMs = entry.retrievedAt ? Date.parse(entry.retrievedAt) : Number.NaN
      if (!Number.isFinite(retrievedAtMs) || nowMs - retrievedAtMs > MAX_COPILOT_CACHE_AGE_MS) {
        continue
      }
      const resetsAt = parseCopilotResetAt(entry.response)
      if (resetsAt !== null && resetsAt <= nowMs) {
        continue
      }
      if (!newest || retrievedAtMs >= newest.retrievedAtMs) {
        newest = { response: entry.response, retrievedAtMs }
      }
    }
    if (newest) {
      break
    }
  }
  // Without a known config login, refuse an ambiguous multi-account cache rather than guessing.
  if (targetLogin === null && seenLogins.size > 1) {
    return null
  }
  return newest
}
