import { tmpdir } from 'node:os'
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

// Why socks5h/socks4a: libcurl resolves DNS locally for socks5:// and socks4://, whereas Chromium and Go resolve via the proxy.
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

// Why: libcurl honors ALL_PROXY/all_proxy alongside scheme-specific vars, unlike Go's net/http.
function hasInheritedLibcurlProxy(
  env: NodeJS.ProcessEnv,
  protocol: 'http:' | 'https:',
  platform: NodeJS.Platform
): boolean {
  return (
    hasEnvKeyValue(env, ALL_PROXY_KEYS, platform) ||
    hasEnvKeyValue(env, protocol === 'http:' ? HTTP_PROXY_KEYS : HTTPS_PROXY_KEYS, platform)
  )
}

// Why: libcurl prefers lowercase no_proxy over uppercase NO_PROXY on POSIX, whereas Go's helper reads NO_PROXY first.
function withLibcurlNoProxyPrecedence(
  baseEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  if (
    platform === 'win32' ||
    baseEnv.NO_PROXY === undefined ||
    !normalizeNoProxyRules(baseEnv.no_proxy)
  ) {
    return baseEnv
  }
  const normalizedEnv: NodeJS.ProcessEnv = { ...baseEnv }
  delete normalizedEnv.NO_PROXY
  return normalizedEnv
}

function parseConfiguredSocks4ProxyUrl(rawProxyUrl: string | null | undefined): string | null {
  const trimmed = rawProxyUrl?.trim()
  if (!trimmed) {
    return null
  }
  const canonicalInput = /^socks4a:\/\//i.test(trimmed)
    ? trimmed.replace(/^socks4a:/i, 'socks4:')
    : trimmed
  const configured = normalizeProxyUrl(canonicalInput)
  if (!configured.ok || !configured.value) {
    return null
  }
  return new URL(configured.value).protocol === 'socks4:' ? configured.value : null
}

/** Resolves ordered proxy env attempts for a plugin Git invocation using libcurl precedence. */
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
  if (!remoteUrl || (protocol !== 'https:' && protocol !== 'http:')) {
    return [baseEnv]
  }
  const platform = options.platform ?? process.platform
  if (hasInheritedLibcurlProxy(baseEnv, protocol, platform)) {
    return [baseEnv]
  }
  const resolverBaseEnv = withLibcurlNoProxyPrecedence(baseEnv, platform)
  const settings =
    options.settings !== undefined ? options.settings : (readNetworkProxySettings() ?? undefined)
  const socks4ProxyUrl = parseConfiguredSocks4ProxyUrl(settings?.httpProxyUrl)
  if (socks4ProxyUrl) {
    const unbypassed = excludeTargetsBypassedByNoProxy(
      readInheritedBypassRules(resolverBaseEnv, platform),
      [remoteUrl]
    )
    if (unbypassed.allBypassed) {
      return [baseEnv]
    }
    const bypass = buildSettingsGoBypassRules(settings?.httpProxyBypassRules, unbypassed.targetUrls)
    if (bypass.allBypassed) {
      return [baseEnv]
    }
    return [
      withRemoteSocksDns(
        applyProxyEnvToChild(resolverBaseEnv, socks4ProxyUrl, bypass.rules, {
          preserveExistingSchemeKeys: true,
          platform
        }),
        baseEnv
      )
    ]
  }
  const resolved = await resolveConfiguredOrSystemProxyEnv(resolverBaseEnv, {
    settings,
    ...(options.proxySession !== undefined ? { proxySession: options.proxySession } : {}),
    targetUrls: [remoteUrl],
    platform,
    signal: options.signal
  })
  return [resolved.env ?? resolverBaseEnv, ...resolved.fallbackEnvs].map((env) =>
    env === resolverBaseEnv ? baseEnv : withRemoteSocksDns(env, baseEnv)
  )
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

let blobFetchSupport: Promise<boolean> | undefined
export function gitSupportsBlobFetch(): Promise<boolean> {
  blobFetchSupport ??= runPluginGit(['version'], tmpdir()).then(
    pluginGitSupportsBlobFetch,
    () => false
  )
  return blobFetchSupport
}

/** Resolves `url` after applying Git's `insteadOf` rewrites without contacting the remote. */
export async function resolvePluginGitEffectiveUrl(url: string): Promise<string> {
  try {
    const resolved = await runPluginGit(pluginGitResolveUrlArgs(url), tmpdir())
    return resolved || url
  } catch {
    return url
  }
}

/** Whether Git downloads `url` over HTTPS once the user's insteadOf rewrites apply. */
export async function pluginGitUrlResolvesToHttps(url: string): Promise<boolean> {
  return URL.parse(await resolvePluginGitEffectiveUrl(url))?.protocol === 'https:'
}
