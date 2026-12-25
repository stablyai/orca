import {
  buildConfiguredProxyEnv,
  chromiumBypassRulesToNoProxyEntries,
  inheritedNoProxyEntries,
  LOOPBACK_NO_PROXY_ENTRIES,
  NO_PROXY_ENV_KEYS,
  PROXY_ENV_KEYS
} from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'

export const GO_NET_HTTP_UNSUPPORTED_PROXY_PROTOCOLS = new Set(['socks:', 'socks4:'])
const PROXY_URL_KEYS = new Set(PROXY_ENV_KEYS.map((key) => key.toLowerCase()))
const NO_PROXY_KEY_LOWER = 'no_proxy'
const SCHEME_ENV_PAIRS = [
  ['HTTP_PROXY', 'http_proxy'],
  ['HTTPS_PROXY', 'https_proxy'],
  ['ALL_PROXY', 'all_proxy']
] as const

export function hasAnyInheritedProxyEnv(env: NodeJS.ProcessEnv): boolean {
  return Object.entries(env).some(
    ([key, value]) => PROXY_URL_KEYS.has(key.toLowerCase()) && Boolean(value?.trim())
  )
}

export function hasEnvKeyValue(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
  platform: NodeJS.Platform
): boolean {
  if (platform === 'win32') {
    const target = new Set(names.map((name) => name.toLowerCase()))
    return Object.entries(env).some(
      ([key, value]) => target.has(key.toLowerCase()) && Boolean(value?.trim())
    )
  }
  return names.some((name) => Boolean(env[name]?.trim()))
}

/** An override for one spelling of a proxy variable must replace its pair, or tools preferring the
 *  other spelling keep the inherited value. */
export function dropProxyEnvOverriddenBy(
  env: NodeJS.ProcessEnv,
  overrides: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): void {
  const normalize = (key: string): string =>
    platform === 'win32' ? key.toUpperCase() : key.toLowerCase()
  const overridden = new Set(Object.keys(overrides).map(normalize))
  for (const key of Object.keys(env)) {
    if (schemeEnvName(key) && overridden.has(normalize(key))) {
      delete env[key]
    }
  }
}

function schemeEnvName(key: string): string | null {
  const name = key.toLowerCase()
  return name === NO_PROXY_KEY_LOWER ||
    name === 'http_proxy' ||
    name === 'https_proxy' ||
    name === 'all_proxy'
    ? name
    : null
}

export function readInheritedBypassRules(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  options: { mergeSpellings?: boolean } = {}
): string[] {
  if (options.mergeSpellings !== true) {
    for (const name of NO_PROXY_ENV_KEYS) {
      const found = Object.entries(env).find(
        ([key, value]) =>
          (platform === 'win32' ? key.toLowerCase() === name.toLowerCase() : key === name) &&
          Boolean(value?.trim())
      )
      if (found) {
        const entries = inheritedNoProxyEntries(found[1])
        if (entries.length > 0) {
          return entries
        }
      }
    }
    return []
  }
  const entries: string[] = []
  for (const [key, value] of Object.entries(env)) {
    if (isInheritedNoProxyKey(key, platform) && value?.trim()) {
      entries.push(...inheritedNoProxyEntries(value))
    }
  }
  return [...new Set(entries)]
}

/** A value that is exactly `*` means "never proxy" in curl; a `*` inside a longer list does not. */
export function hasStandaloneInheritedWildcard(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): boolean {
  for (const [key, value] of Object.entries(env)) {
    if (isInheritedNoProxyKey(key, platform) && value === '*') {
      return true
    }
  }
  return false
}

function isInheritedNoProxyKey(key: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32'
    ? key.toLowerCase() === NO_PROXY_KEY_LOWER
    : key === 'NO_PROXY' || key === NO_PROXY_KEY_LOWER
}

export function applyProxyEnvToChild(
  baseEnv: NodeJS.ProcessEnv,
  proxyUrl: string,
  extraBypassRules: readonly string[],
  options: { preserveExistingSchemeKeys?: boolean; platform?: NodeJS.Platform } = {}
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform
  const proxyEnv = buildConfiguredProxyEnv({ httpProxyUrl: proxyUrl })
  const nextEnv: NodeJS.ProcessEnv = { ...baseEnv }
  const preserve = options.preserveExistingSchemeKeys === true
  for (const [upper, lower] of SCHEME_ENV_PAIRS) {
    if (preserve && hasEnvKeyValue(baseEnv, [upper, lower], platform)) {
      continue
    }
    for (const key of Object.keys(nextEnv)) {
      if (platform === 'win32' ? key.toLowerCase() === lower : key === upper || key === lower) {
        delete nextEnv[key]
      }
    }
    nextEnv[upper] = proxyEnv[upper]
    nextEnv[lower] = proxyEnv[lower]
  }
  for (const key of Object.keys(nextEnv)) {
    if (
      platform === 'win32'
        ? key.toLowerCase() === NO_PROXY_KEY_LOWER
        : key === 'NO_PROXY' || key === 'no_proxy'
    ) {
      delete nextEnv[key]
    }
  }
  const noProxy = [
    ...new Set([
      ...readInheritedBypassRules(baseEnv, platform, { mergeSpellings: true }),
      ...extraBypassRules
    ])
  ].join(',')
  nextEnv.NO_PROXY = noProxy
  nextEnv.no_proxy = noProxy
  return nextEnv
}

// For Go-based CLIs such as glab: unlike buildConfiguredProxyEnv's shared policy, an inherited
// proxy env wins and NO_PROXY is unioned so no working setup regresses.
export function withConfiguredProxyEnv(
  env: NodeJS.ProcessEnv | undefined,
  settings = readNetworkProxySettings(),
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv | undefined {
  const proxyEnv = buildConfiguredProxyEnv(settings)
  const proxyUrl = proxyEnv.HTTPS_PROXY
  if (!proxyUrl || GO_NET_HTTP_UNSUPPORTED_PROXY_PROTOCOLS.has(new URL(proxyUrl).protocol)) {
    return env
  }
  const baseEnv = env ?? process.env
  if (hasAnyInheritedProxyEnv(baseEnv)) {
    return env
  }
  return applyProxyEnvToChild(baseEnv, proxyUrl, proxyEnv.NO_PROXY.split(',').filter(Boolean), {
    platform
  })
}

/** The Settings proxy wins over an inherited one; no Settings proxy keeps `env`.
 *  Bypass is the inherited NO_PROXY, the Settings bypass converted for NO_PROXY, and loopback. */
export function withSettingsProxyEnv(
  env: NodeJS.ProcessEnv | undefined,
  settings = readNetworkProxySettings(),
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv | undefined {
  const proxyEnv = buildConfiguredProxyEnv(settings)
  if (!proxyEnv.HTTPS_PROXY) {
    return env
  }
  const baseEnv = { ...(env ?? process.env) }
  const inheritedEntries = readInheritedBypassRules(baseEnv, platform, { mergeSpellings: true })
  const settingsEntries = chromiumBypassRulesToNoProxyEntries(settings?.httpProxyBypassRules)
  const globalBypass =
    settingsEntries.includes('*') || hasStandaloneInheritedWildcard(baseEnv, platform)
  const bypassEntries = [
    ...inheritedEntries.filter((entry) => entry !== '*'),
    ...settingsEntries.filter((entry) => entry !== '*'),
    ...LOOPBACK_NO_PROXY_ENTRIES
  ]
  if (platform === 'win32') {
    // Windows env names ignore case, so a mixed-case alias would fight the value written here.
    const replaced = new Set(Object.keys(proxyEnv).map((key) => key.toLowerCase()))
    for (const key of Object.keys(baseEnv)) {
      if (replaced.has(key.toLowerCase())) {
        delete baseEnv[key]
      }
    }
  }
  const noProxy = globalBypass ? '*' : [...new Set(bypassEntries)].join(',')
  return { ...baseEnv, ...proxyEnv, NO_PROXY: noProxy, no_proxy: noProxy }
}
