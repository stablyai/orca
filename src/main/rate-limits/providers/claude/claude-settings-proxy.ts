import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import {
  buildConfiguredProxyEnv,
  normalizeNoProxyRules,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../../../shared/network/network-proxy'
import { claudeManagedSettingsFile } from '../../../claude/configuration/claude-managed-settings-file'

const settingsSchema = lazyZodSchema(() =>
  z.object({
    env: z.record(z.string(), z.unknown()).optional(),
    apiKeyHelper: z.unknown().optional()
  })
)
// Claude Code's API proxy lookup (2.1.332): first set key wins; ALL_PROXY is not read.
const CLAUDE_PROXY_KEYS = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'] as const
const CLAUDE_PROXY_ENV_KEYS = new Set<string>([...CLAUDE_PROXY_KEYS, 'no_proxy', 'NO_PROXY'])

type Env = Record<string, string | undefined>

export type ClaudeSettingsFile = { env: Record<string, string>; apiKeyHelper?: unknown }

/** The string env and apiKeyHelper of a Claude settings file; empty when missing or unreadable. */
export async function readClaudeSettingsFile(path: string): Promise<ClaudeSettingsFile> {
  try {
    const settings = settingsSchema.safeParse(
      JSON.parse(withoutByteOrderMark(await readFile(path, 'utf8')))
    ).data
    const env = Object.fromEntries(
      Object.entries(settings?.env ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
    return { env, apiKeyHelper: settings?.apiKeyHelper }
  } catch {
    return { env: {} }
  }
}

// Windows env names are case-insensitive, so a later layer's HTTPS_PROXY replaces an earlier https_proxy.
function proxyEnvKey(key: string): string {
  const lower = key.toLowerCase()
  return process.platform === 'win32' && CLAUDE_PROXY_ENV_KEYS.has(lower) ? lower : key
}

function layerEnv(...layers: Env[]): Env {
  const env: Env = {}
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      env[proxyEnvKey(key)] = value
    }
  }
  return env
}

function resolveClaudeProxy(env: Env): NetworkProxySettings {
  const key = CLAUDE_PROXY_KEYS.find((name) => env[name])
  const { no_proxy: lower, NO_PROXY: upper } = env
  // Claude joins both spellings when they differ and splits the list on commas and whitespace.
  const bypass = lower && upper && lower !== upper ? `${lower},${upper}` : lower || upper
  return {
    httpProxyUrl: normalizeProxyUrl(key ? env[key] : '').value,
    httpProxyBypassRules: normalizeNoProxyRules(bypass)
  }
}

/** The proxy Claude uses when its settings env changes it from what Orca launches it with; null keeps the app-wide path. */
export async function readClaudeSettingsProxy(
  configDir: string,
  networkProxySettings: NetworkProxySettings | undefined
): Promise<NetworkProxySettings | null> {
  const [user, managed] = await Promise.all([
    readClaudeSettingsFile(join(configDir, 'settings.json')),
    readClaudeSettingsFile(claudeManagedSettingsFile())
  ])
  const settingsEnv = layerEnv(user.env, managed.env)
  if (!Object.keys(settingsEnv).some((key) => CLAUDE_PROXY_ENV_KEYS.has(key))) {
    return null
  }
  // Claude applies settings env over the env Orca launches it with, managed settings last.
  // Read only the proxy names: spreading process.env costs O(n^2) getenv scans.
  const inheritedEnv = Object.fromEntries(
    [...CLAUDE_PROXY_ENV_KEYS].map((key) => [key, process.env[key]])
  )
  const launchEnv = layerEnv(inheritedEnv, buildConfiguredProxyEnv(networkProxySettings))
  const proxy = resolveClaudeProxy(layerEnv(launchEnv, settingsEnv))
  const inherited = resolveClaudeProxy(launchEnv)
  const unchanged =
    proxy.httpProxyUrl === inherited.httpProxyUrl &&
    proxy.httpProxyBypassRules === inherited.httpProxyBypassRules
  if (!proxy.httpProxyUrl || unchanged) {
    return null
  }
  // Why: the app CA belongs to the app proxy; a different proxy named in settings.json must not get it.
  const configuredUrl = normalizeProxyUrl(networkProxySettings?.httpProxyUrl ?? '').value
  const caPath = networkProxySettings?.httpProxyCaPath
  return configuredUrl && proxy.httpProxyUrl === configuredUrl && caPath
    ? { ...proxy, httpProxyCaPath: caPath }
    : proxy
}
