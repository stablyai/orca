import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import {
  buildConfiguredProxyEnv,
  normalizeNoProxyRules,
  normalizeProxyUrl,
  withDefaultHttpProxyScheme,
  type NetworkProxySettings
} from '../../../../shared/network/network-proxy'
import { noProxyRulesForChromium } from '../../../../shared/network/proxy-bypass-rules'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { claudeManagedSettingsFile } from '../../../claude/configuration/claude-managed-settings-file'

const settingsSchema = lazyZodSchema(() =>
  z.object({
    env: z.record(z.string(), z.unknown()).optional(),
    apiKeyHelper: z.unknown().optional()
  })
)
// Claude Code's API proxy lookup (2.1.332): first set key wins; ALL_PROXY is not read.
const CLAUDE_PROXY_KEYS = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'] as const
// Headless Node fetch only consults these keys for https: targets (env-proxy-websocket-agent.ts).
const HEADLESS_SECURE_PROXY_KEYS = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'] as const
const CLAUDE_PROXY_ENV_KEYS = new Set<string>([...CLAUDE_PROXY_KEYS, 'no_proxy', 'NO_PROXY'])
const INHERITED_PROXY_LOOKUP_KEYS = [...CLAUDE_PROXY_ENV_KEYS, 'all_proxy', 'ALL_PROXY'] as const
const HTTPS_PROXY_UPPER_KEY = 'HTTPS_PROXY'
const ALL_PROXY_UPPER_KEYS = new Set(INHERITED_PROXY_LOOKUP_KEYS.map((key) => key.toUpperCase()))

function withoutOverriddenProxyKeys(
  source: Readonly<Record<string, string | undefined>>,
  override: Readonly<Record<string, string>> | undefined
): Env {
  if (!override) {
    return source
  }
  const presentUpper = new Set(Object.keys(override).map((key) => key.toUpperCase()))
  // Only an HTTPS_PROXY override replaces the whole proxy family; HTTP_PROXY-only keeps global HTTPS_PROXY.
  const dropsAll = presentUpper.has(HTTPS_PROXY_UPPER_KEY)
  const dropped = dropsAll
    ? ALL_PROXY_UPPER_KEYS
    : new Set([...presentUpper].filter((key) => ALL_PROXY_UPPER_KEYS.has(key)))
  if (dropped.size === 0) {
    return source
  }
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => !dropped.has(key.toUpperCase()))
  )
}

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
function proxyEnvKey(key: string, platform: NodeJS.Platform): string {
  const lower = key.toLowerCase()
  return platform === 'win32' && (CLAUDE_PROXY_ENV_KEYS.has(lower) || lower === 'all_proxy')
    ? lower
    : key
}

function layerEnv(platform: NodeJS.Platform, ...layers: Env[]): Env {
  const env: Env = {}
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      env[proxyEnvKey(key, platform)] = value
    }
  }
  return env
}

function resolveClaudeProxy(
  env: Env,
  proxyKeys: readonly string[] = CLAUDE_PROXY_KEYS
): { settings: NetworkProxySettings; key: string | undefined; invalidMessage?: string } {
  const key = proxyKeys.find((name) => Boolean(env[name]?.trim()))
  const raw = key ? env[key]?.trim() : ''
  const parsed = raw ? normalizeProxyUrl(withDefaultHttpProxyScheme(raw)) : null
  const { no_proxy: lower, NO_PROXY: upper } = env
  // Claude joins both spellings when they differ and splits the list on commas and whitespace.
  const bypass = lower && upper && lower !== upper ? `${lower},${upper}` : lower || upper
  return {
    settings: {
      httpProxyUrl: parsed?.ok ? parsed.value : '',
      httpProxyBypassRules: normalizeNoProxyRules(bypass)
    },
    key,
    ...(parsed && !parsed.ok ? { invalidMessage: parsed.message } : {})
  }
}

function isSupportedHeadlessProxyUrl(proxyUrl: string | null | undefined): boolean {
  if (!proxyUrl) {
    return false
  }
  try {
    const parsed = new URL(proxyUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false
    }
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    return Number.isInteger(port) && port >= 1 && port <= 65535
  } catch {
    return false
  }
}

export type ResolveClaudeSettingsProxyInput = {
  userEnv?: Readonly<Record<string, string>>
  managedEnv?: Readonly<Record<string, string>>
  networkProxySettings?: NetworkProxySettings
  /** Per-agent env overrides Orca launches Claude with (`agentDefaultEnv.claude`). */
  agentEnv?: Readonly<Record<string, string>>
  inheritedEnv?: Env
  /** True on headless Node hosts whose `client.fetch` ignores `HTTP_PROXY` for `https:` URLs. */
  appWideUsesSecureProxyKeysOnly?: boolean
  platform?: NodeJS.Platform
}

/** The proxy Claude uses when its agent or settings env changes it from the app-wide path; `{ httpProxyUrl: '' }` explicitly disables an active app-wide proxy, and `null` keeps app-wide. */
export function resolveClaudeSettingsProxyFromEnvs(
  input: ResolveClaudeSettingsProxyInput
): NetworkProxySettings | null {
  const platform = input.platform ?? process.platform
  const settingsEnv = layerEnv(platform, input.userEnv ?? {}, input.managedEnv ?? {})
  const agentEnv = input.agentEnv ? layerEnv(platform, input.agentEnv) : {}
  const hasOverride =
    Object.keys(settingsEnv).some((key) => CLAUDE_PROXY_ENV_KEYS.has(key)) ||
    Object.keys(agentEnv).some((key) => CLAUDE_PROXY_ENV_KEYS.has(key))
  if (!hasOverride) {
    return null
  }
  // Claude applies settings env over the env Orca launches it with, managed settings last.
  // Read only the proxy names: spreading process.env costs O(n^2) getenv scans.
  const envSource = input.inheritedEnv ?? process.env
  const inheritedEnv: Env = Object.fromEntries(
    INHERITED_PROXY_LOOKUP_KEYS.map((key) => [key, envSource[key]])
  )
  const configuredProxyEnv = buildConfiguredProxyEnv(input.networkProxySettings)
  const appWideEnv = layerEnv(platform, inheritedEnv, configuredProxyEnv)
  const launchEnv = layerEnv(
    platform,
    withoutOverriddenProxyKeys(inheritedEnv, input.agentEnv),
    withoutOverriddenProxyKeys(configuredProxyEnv, input.agentEnv),
    agentEnv
  )
  const proxy = resolveClaudeProxy(layerEnv(platform, launchEnv, settingsEnv))
  // Fail closed when Claude's own settings or agent env specifies an invalid proxy URL.
  if (
    proxy.invalidMessage &&
    proxy.key &&
    (Boolean(settingsEnv[proxy.key]?.trim()) || Boolean(agentEnv[proxy.key]?.trim()))
  ) {
    throw new Error(`Claude configures an invalid proxy URL: ${proxy.invalidMessage}`)
  }
  const rawInherited = resolveClaudeProxy(
    appWideEnv,
    input.appWideUsesSecureProxyKeysOnly ? HEADLESS_SECURE_PROXY_KEYS : CLAUDE_PROXY_KEYS
  )
  // Headless client.fetch cannot tunnel non-HTTP(S) proxies (scheme proxies fail closed; ALL_PROXY goes direct),
  // so compare Claude proxy URLs against usable headless proxies while treating any named app-wide proxy as active for direct opt-out.
  const inheritedUrl =
    input.appWideUsesSecureProxyKeysOnly &&
    !isSupportedHeadlessProxyUrl(rawInherited.settings.httpProxyUrl)
      ? ''
      : rawInherited.settings.httpProxyUrl
  if (!proxy.settings.httpProxyUrl) {
    // Only an explicit opt-out (no Claude proxy variable set) disables the app-wide proxy;
    // an unparseable inherited proxy value keeps the app-wide route so headless fails closed.
    return proxy.key === undefined && rawInherited.key
      ? { httpProxyUrl: '', httpProxyBypassRules: '' }
      : null
  }
  // Desktop settings-source proxy rules use Chromium exact-host syntax, while Claude/env use NO_PROXY subdomain syntax.
  const desktopSettingsBypass =
    !input.appWideUsesSecureProxyKeysOnly &&
    Boolean(input.networkProxySettings?.httpProxyUrl?.trim())
  const effectiveBypassMatches = desktopSettingsBypass
    ? noProxyRulesForChromium(proxy.settings.httpProxyBypassRules ?? '') ===
      (rawInherited.settings.httpProxyBypassRules ?? '')
    : proxy.settings.httpProxyBypassRules === rawInherited.settings.httpProxyBypassRules
  const unchanged = proxy.settings.httpProxyUrl === inheritedUrl && effectiveBypassMatches
  return !unchanged ? proxy.settings : null
}

function managedSettingsLookupEnv(
  agentEnv: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const managedPath = agentEnv
    ? readEnvironmentVariable(agentEnv, 'CLAUDE_CODE_MANAGED_SETTINGS_PATH', platform)
    : undefined
  if (managedPath === undefined) {
    return process.env
  }
  return {
    CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedPath,
    PROGRAMFILES: readEnvironmentVariable(process.env, 'PROGRAMFILES', platform)
  }
}

/** The proxy Claude uses when its agent or settings env changes it from the app-wide path; `{ httpProxyUrl: '' }` explicitly disables an active app-wide proxy, and `null` keeps app-wide. */
export async function readClaudeSettingsProxy(
  configDir: string,
  networkProxySettings: NetworkProxySettings | undefined,
  agentEnv?: Readonly<Record<string, string>>,
  options?: { appWideUsesSecureProxyKeysOnly?: boolean }
): Promise<NetworkProxySettings | null> {
  const [user, managed] = await Promise.all([
    readClaudeSettingsFile(join(configDir, 'settings.json')),
    readClaudeSettingsFile(claudeManagedSettingsFile(managedSettingsLookupEnv(agentEnv)))
  ])
  return resolveClaudeSettingsProxyFromEnvs({
    userEnv: user.env,
    managedEnv: managed.env,
    networkProxySettings,
    agentEnv,
    appWideUsesSecureProxyKeysOnly: options?.appWideUsesSecureProxyKeysOnly
  })
}
