import { tmpdir } from 'node:os'
import { memoizeSuccessfulLoad } from '../../../shared/concurrency/memoize-successful-load'
import { readGitCommandFailureText } from '../../../shared/git/commands/git-command-failure-text'
import {
  normalizeNoProxyRules,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../../shared/network/network-proxy'
import {
  pluginGitResolveUrlArgs,
  pluginGitSupportsBlobFetch
} from '../../../shared/plugins/installation/plugin-git-arguments'
import { parsePluginGitUrl } from '../../../shared/plugins/installation/plugin-git-url'
import { readNetworkProxySettings } from '../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  applyProxyEnvToChild,
  hasEnvKeyValue,
  readInheritedBypassRules
} from '../../network/configured-proxy-child-env'
import type { ProxySession } from '../../network/electron-default-proxy-session'
import { resolveConfiguredOrSystemProxyEnv } from '../../network/system-proxy-child-env'
import {
  buildSettingsGoBypassRules,
  excludeTargetsBypassedByNoProxy,
  shouldRetrySystemProxyConnectionFailure
} from '../../network/system-proxy-pac-rules'

const PLUGIN_GIT_TIMEOUT_MS = 120_000
const CURL_PROXY_CONNECT_FAILURE =
  /could not resolve proxy|could not connect to proxy|proxy connect aborted|failed to connect to .+ (?:port \d+|over proxy\b)|unable to connect to|received http code 50[234] from proxy|socks[45][ah]?[^.\n]{0,80}(?:connect|refused|reset|unreachable|timed?\s*out|failed)/i
const PROXY_AUTH_407_PATTERN =
  /\bHTTP\/\d(?:\.\d)?\s+407\b|\bhttp\s+(?:code\s+)?407\b|\bresponse\s+407\b|\b407\s+proxy\b|proxy\s+auth(?:entication|ori[sz]ation)\s+required|username\/password authentication failed/i
const HTTP_PROXY_KEYS = ['HTTP_PROXY', 'http_proxy'] as const
const HTTPS_PROXY_KEYS = ['HTTPS_PROXY', 'https_proxy'] as const
const ALL_PROXY_KEYS = ['ALL_PROXY', 'all_proxy'] as const
const PROXY_URL_KEYS = [...HTTP_PROXY_KEYS, ...HTTPS_PROXY_KEYS, ...ALL_PROXY_KEYS] as const

export function shouldRetryPluginGitProxyError(errorText: string): boolean {
  if (!errorText || PROXY_AUTH_407_PATTERN.test(errorText)) {
    return false
  }
  return (
    CURL_PROXY_CONNECT_FAILURE.test(errorText) || shouldRetrySystemProxyConnectionFailure(errorText)
  )
}

// Why socks5h/socks4a: libcurl resolves DNS locally for socks5:// and socks4://, unlike Chromium and Go.
function withRemoteSocksDns(
  candidate: NodeJS.ProcessEnv,
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  if (candidate === baseEnv) {
    return baseEnv
  }
  let nextEnv: NodeJS.ProcessEnv | undefined
  for (const key of PROXY_URL_KEYS) {
    const value = candidate[key]
    if (typeof value !== 'string' || value === baseEnv[key]) {
      continue
    }
    if (/^socks5:\/\//i.test(value)) {
      nextEnv ??= { ...candidate }
      nextEnv[key] = value.replace(/^socks5:/i, 'socks5h:')
    } else if (/^socks4:\/\//i.test(value)) {
      nextEnv ??= { ...candidate }
      nextEnv[key] = value.replace(/^socks4:/i, 'socks4a:')
    }
  }
  return nextEnv ?? candidate
}

function hasInheritedLibcurlProxy(
  env: NodeJS.ProcessEnv,
  scheme: 'http' | 'https',
  platform: NodeJS.Platform
): boolean {
  const schemeKeys = scheme === 'http' ? HTTP_PROXY_KEYS : HTTPS_PROXY_KEYS
  return hasEnvKeyValue(env, ALL_PROXY_KEYS, platform) || hasEnvKeyValue(env, schemeKeys, platform)
}

// Why: libcurl prefers lowercase no_proxy on POSIX and ignores port-qualified entries.
function isPortQualifiedNoProxy(rule: string): boolean {
  const trimmed = rule.trim()
  return trimmed.startsWith('[') ? /^\[[^\]]+\]:\d+$/.test(trimmed) : /^[^:]+:\d+$/.test(trimmed)
}

function prepareLibcurlBypassEnv(
  baseEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): {
  resolverBaseEnv: NodeJS.ProcessEnv
  bypassCheckEnv: NodeJS.ProcessEnv
  originalRules: string[]
  libcurlRules: string[]
} {
  const useLower =
    platform !== 'win32' &&
    baseEnv.NO_PROXY !== undefined &&
    Boolean(normalizeNoProxyRules(baseEnv.no_proxy))
  const resolverBaseEnv = useLower ? { ...baseEnv } : baseEnv
  if (useLower) {
    delete resolverBaseEnv.NO_PROXY
  }
  const originalRules = readInheritedBypassRules(resolverBaseEnv, platform)
  const libcurlRules = originalRules.filter((rule) => !isPortQualifiedNoProxy(rule))
  if (libcurlRules.length === originalRules.length) {
    return { resolverBaseEnv, bypassCheckEnv: resolverBaseEnv, originalRules, libcurlRules }
  }
  const bypassCheckEnv: NodeJS.ProcessEnv = { ...resolverBaseEnv }
  for (const key of Object.keys(bypassCheckEnv)) {
    if (
      platform === 'win32'
        ? key.toLowerCase() === 'no_proxy'
        : key === 'NO_PROXY' || key === 'no_proxy'
    ) {
      delete bypassCheckEnv[key]
    }
  }
  if (libcurlRules.length > 0) {
    const joined = libcurlRules.join(',')
    bypassCheckEnv.NO_PROXY = joined
    bypassCheckEnv.no_proxy = joined
  }
  return { resolverBaseEnv, bypassCheckEnv, originalRules, libcurlRules }
}

// Why socks -> socks5: Chromium/Electron and Orca treat bare socks:// as SOCKS5 (rewritten to socks5h:// below).
function parseConfiguredLibcurlSocksProxyUrl(
  rawProxyUrl: string | null | undefined
): string | null {
  const trimmed = rawProxyUrl?.trim()
  if (!trimmed) {
    return null
  }
  const configured = normalizeProxyUrl(
    /^socks4a:\/\//i.test(trimmed) ? trimmed.replace(/^socks4a:/i, 'socks4:') : trimmed
  )
  if (!configured.ok || !configured.value) {
    return null
  }
  const protocol = new URL(configured.value).protocol
  if (protocol === 'socks4:') {
    return configured.value
  }
  return protocol === 'socks:' ? configured.value.replace(/^socks:/i, 'socks5:') : null
}

/** Overrides any user `protocol.<helper>.allow`, so an insteadOf rewrite cannot reach a custom
 *  git-remote-* helper; a stricter inherited allowlist still narrows it. */
export function pluginGitAllowedProtocols(inherited = process.env.GIT_ALLOW_PROTOCOL): string {
  const allowed = ['https', 'ssh']
  if (inherited === undefined) {
    return allowed.join(':')
  }
  const narrowed = new Set(inherited.split(':'))
  // An empty list allows no transport, matching Git's reading of an empty variable.
  return allowed.filter((name) => narrowed.has(name)).join(':')
}

/** Resolves ordered proxy env attempts for a plugin Git invocation using libcurl semantics. */
export async function resolvePluginGitProxyAttempts(
  baseEnv: NodeJS.ProcessEnv,
  remoteUrl: string | undefined,
  options: {
    settings?: NetworkProxySettings
    proxySession?: ProxySession | null
    platform?: NodeJS.Platform
    signal?: AbortSignal
  } = {}
): Promise<NodeJS.ProcessEnv[]> {
  const protocol = remoteUrl ? URL.parse(remoteUrl)?.protocol : undefined
  const scheme = protocol?.slice(0, -1)
  const allowedProtocols = new Set(
    (baseEnv.GIT_ALLOW_PROTOCOL ?? pluginGitAllowedProtocols()).split(':').filter(Boolean)
  )
  if (!remoteUrl || (scheme !== 'https' && scheme !== 'http') || !allowedProtocols.has(scheme)) {
    return [baseEnv]
  }
  const platform = options.platform ?? process.platform
  if (hasInheritedLibcurlProxy(baseEnv, scheme, platform)) {
    return [baseEnv]
  }
  const { resolverBaseEnv, bypassCheckEnv, originalRules, libcurlRules } = prepareLibcurlBypassEnv(
    baseEnv,
    platform
  )
  const settings =
    options.settings !== undefined ? options.settings : (readNetworkProxySettings() ?? undefined)
  const socksProxyUrl = parseConfiguredLibcurlSocksProxyUrl(settings?.httpProxyUrl)
  if (socksProxyUrl) {
    const unbypassed = excludeTargetsBypassedByNoProxy(libcurlRules, [remoteUrl])
    if (unbypassed.allBypassed) {
      return [baseEnv]
    }
    const bypass = buildSettingsGoBypassRules(settings?.httpProxyBypassRules, unbypassed.targetUrls)
    if (bypass.allBypassed) {
      return [baseEnv]
    }
    const next = applyProxyEnvToChild(resolverBaseEnv, socksProxyUrl, bypass.rules, {
      preserveExistingSchemeKeys: true,
      platform
    })
    return [withRemoteSocksDns(next, baseEnv)]
  }
  const resolved = await resolveConfiguredOrSystemProxyEnv(bypassCheckEnv, {
    settings,
    ...(options.proxySession !== undefined ? { proxySession: options.proxySession } : {}),
    targetUrls: [remoteUrl],
    platform,
    signal: options.signal
  })
  return [resolved.env ?? bypassCheckEnv, ...resolved.fallbackEnvs].map((env) => {
    if (env === bypassCheckEnv) {
      return baseEnv
    }
    if (bypassCheckEnv === resolverBaseEnv || originalRules.length === 0) {
      return withRemoteSocksDns(env, baseEnv)
    }
    const merged = [
      ...new Set([...originalRules, ...readInheritedBypassRules(env, platform)])
    ].join(',')
    return withRemoteSocksDns({ ...env, NO_PROXY: merged, no_proxy: merged }, baseEnv)
  })
}

const pluginGitShutdown = new AbortController()

/** Stops every running and later plugin Git call so no clone outlives the app. */
export function abortPluginGitForShutdown(): void {
  pluginGitShutdown.abort()
}

/** Runs system Git with argv-only invocation so credential helpers and SSH
 * remotes work without exposing an executable remote-helper surface. */
export async function runPluginGit(
  args: string[],
  cwd: string,
  signal?: AbortSignal,
  stdin?: string,
  options?: { remoteUrl?: string }
): Promise<string> {
  const effectiveSignal = signal
    ? AbortSignal.any([signal, pluginGitShutdown.signal])
    : pluginGitShutdown.signal
  const baseEnv = { ...process.env, GIT_ALLOW_PROTOCOL: pluginGitAllowedProtocols() }
  const attempts = await resolvePluginGitProxyAttempts(baseEnv, options?.remoteUrl, {
    signal: effectiveSignal
  })
  for (let i = 0; i < attempts.length; i += 1) {
    try {
      const { stdout } = await gitExecFileAsync(args, {
        cwd,
        ...(stdin !== undefined ? { stdin } : {}),
        env: attempts[i],
        timeout: PLUGIN_GIT_TIMEOUT_MS,
        signal: effectiveSignal,
        // Why: abort must stop remote-https and index-pack too, and settle only once they exit.
        terminationBarrier: true
      })
      return stdout.trim()
    } catch (error) {
      if (
        i + 1 >= attempts.length ||
        effectiveSignal.aborted ||
        !shouldRetryPluginGitProxyError(readGitCommandFailureText(error))
      ) {
        throw error
      }
    }
  }
  throw new Error('plugin Git proxy attempts were empty')
}

export const gitSupportsBlobFetch = memoizeSuccessfulLoad(() =>
  runPluginGit(['version'], tmpdir()).then(pluginGitSupportsBlobFetch)
)

/** Resolves `url` after applying Git's `insteadOf` rewrites without contacting the remote. */
export async function resolvePluginGitEffectiveUrl(url: string): Promise<string> {
  const parsed = parsePluginGitUrl(url)
  if (!parsed) {
    return url
  }
  try {
    return (await runPluginGit(pluginGitResolveUrlArgs(parsed.gitUrl), tmpdir())) || parsed.gitUrl
  } catch {
    return parsed.gitUrl
  }
}

/** Whether Git downloads `url` over HTTPS once the user's insteadOf rewrites apply. */
export async function pluginGitUrlResolvesToHttps(url: string): Promise<boolean> {
  const parsed = parsePluginGitUrl(url)
  return parsed
    ? URL.parse(await resolvePluginGitEffectiveUrl(parsed.gitUrl))?.protocol === 'https:'
    : false
}
