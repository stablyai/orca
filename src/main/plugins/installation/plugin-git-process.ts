import { tmpdir } from 'node:os'
import { readGitCommandFailureText } from '../../../shared/git/commands/git-command-failure-text'
import {
  pluginGitResolveUrlArgs,
  pluginGitSupportsBlobFetch
} from '../../../shared/plugins/installation/plugin-git-arguments'
import { readNetworkProxySettings } from '../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { resolveConfiguredOrSystemProxyEnv } from '../../network/system-proxy-child-env'
import { shouldRetrySystemProxyConnectionFailure } from '../../network/system-proxy-pac-rules'

const PLUGIN_GIT_TIMEOUT_MS = 120_000
const CURL_PROXY_CONNECT_FAILURE =
  /could not resolve proxy|could not connect to proxy|proxy connect aborted|failed to connect to .+ (?:port \d+|over proxy\b)|unable to connect to|received http code 50[234] from proxy|socks[45][ah]?[^.\n]{0,80}(?:connect|refused|reset|unreachable|timed?\s*out|failed)/i
const PROXY_AUTH_407_PATTERN =
  /\bHTTP\/\d(?:\.\d)?\s+407\b|\bhttp\s+(?:code\s+)?407\b|\bresponse\s+407\b|\b407\s+proxy\b|proxy\s+auth(?:entication|ori[sz]ation)\s+required|username\/password authentication failed/i
const PROXY_URL_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy'
] as const

export function shouldRetryPluginGitProxyError(errorText: string): boolean {
  if (!errorText || PROXY_AUTH_407_PATTERN.test(errorText)) {
    return false
  }
  return (
    CURL_PROXY_CONNECT_FAILURE.test(errorText) || shouldRetrySystemProxyConnectionFailure(errorText)
  )
}

// Why socks5h: libcurl resolves DNS locally for socks5://, whereas Chromium and Go resolve via the proxy.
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
    if (typeof value === 'string' && value !== baseEnv[key] && /^socks5:\/\//i.test(value)) {
      nextEnv ??= { ...candidate }
      nextEnv[key] = value.replace(/^socks5:/i, 'socks5h:')
    }
  }
  return nextEnv ?? candidate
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
  const remoteUrl = options?.remoteUrl
  const protocol = remoteUrl ? URL.parse(remoteUrl)?.protocol : undefined
  const resolved =
    remoteUrl && (protocol === 'https:' || protocol === 'http:')
      ? await resolveConfiguredOrSystemProxyEnv(baseEnv, {
          settings: readNetworkProxySettings() ?? undefined,
          targetUrls: [remoteUrl],
          signal: effectiveSignal
        })
      : undefined
  const attempts = resolved
    ? [resolved.env ?? baseEnv, ...resolved.fallbackEnvs].map((env) =>
        withRemoteSocksDns(env, baseEnv)
      )
    : [baseEnv]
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
