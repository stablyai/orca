import { resolve } from 'node:path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveTuiAgentLaunchEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { expandHomeEnv } from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  buildConfiguredProxyEnv,
  buildLaunchProxyEnv,
  type NetworkProxySettings
} from '#shared/network/network-proxy'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { resolveConfiguredOrSystemProxyEnv } from '../../../network/system-proxy-child-env'
import { invalidateSystemProxyLookupCache } from '../../../network/system-proxy-lookup-cache'
import {
  isProxyAuthenticationError,
  shouldRetrySystemProxyConnectionFailure
} from '../../../network/system-proxy-pac-rules'
import type { CodexAuthPresence } from './codex-auth-presence'
import { getCodexHomePath } from './codex-backend-auth'
import type { CodexUsageProxySettings } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'

const CODEX_USAGE_PROXY_PROBE_URLS = [
  'https://chatgpt.com/backend-api/wham/usage',
  'https://api.openai.com/'
] as const
const EMPTY_PROXY_SETTINGS: NetworkProxySettings = { httpProxyUrl: '', httpProxyBypassRules: '' }
const CODEX_SYSTEM_PROXY_CACHE_TTL_MS = 60_000
const FAILED_PAC_PROXY_TTL_MS = 5 * 60 * 1000
const MAX_FAILED_PAC_PROXIES = 16
const MAX_PAC_ATTEMPTS = 3
const CODEX_CA_ENV_KEYS = ['CODEX_CA_CERTIFICATE', 'SSL_CERT_FILE', 'SSL_CERT_DIR']
const DIRECT_ROUTE_KEY = '__direct__'

// Exclude 407 regardless of proxy/client wording (e.g. reqwest "proxy authorization required" or "unsuccessful tunnel (407)").
const PROXY_AUTH_407_PATTERN = /\b407\b|proxy\s+authori[sz]ation\s+required/i
// Rust/reqwest emits different proxy/transport failure strings than Go's net/http proxyconnect.
const RUST_PROXY_CONNECT_FAILURE =
  /\b(?:proxy|tunnel)\b[^.\n]{0,80}(?:connect|refused|reset|unreachable|timed?\s*out|eof|closed|error)|(?:connection refused|tcp connect error|failed to connect|connect error)/i

const failedPacProxyUntil = new Map<string, number>()

type CodexHostProxyAttempt = {
  env: NodeJS.ProcessEnv
  routeKey: string | null
  isDirect: boolean
}

type CodexHostProxyPlan = {
  attempts: readonly CodexHostProxyAttempt[]
  fromSystemProxyLookup?: boolean
}

export function isManagedHostCodexHome(codexHomePath: string | null | undefined): boolean {
  if (!codexHomePath || parseWslUncPath(codexHomePath)) {
    return false
  }
  const normalizedTarget = resolve(codexHomePath)
  const normalizedSystem = resolve(getCodexHomePath())
  return process.platform === 'win32'
    ? normalizedTarget.toLowerCase() !== normalizedSystem.toLowerCase()
    : normalizedTarget !== normalizedSystem
}

function hasInheritedAllProxy(env: NodeJS.ProcessEnv): boolean {
  return Object.entries(env).some(
    ([key, value]) => key.toLowerCase() === 'all_proxy' && Boolean(value?.trim())
  )
}

function readHttpsProxyKey(env: NodeJS.ProcessEnv): string | null {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
    const val = env[key]?.trim()
    if (val) {
      return val
    }
  }
  return null
}

function readAgentCaEnv(agentEnv: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const caEnv: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(agentEnv)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key
    if (CODEX_CA_ENV_KEYS.includes(name)) {
      caEnv[name] = value
    }
  }
  return caEnv
}

/** The host env a Codex launch gets when its agent env names an HTTPS proxy; null keeps the app-wide route. */
export function resolveCodexAgentProxyEnv(
  baseEnv: NodeJS.ProcessEnv,
  settings: CodexUsageProxySettings | undefined
): NodeJS.ProcessEnv | null {
  const agentEnv = expandHomeEnv(resolveTuiAgentLaunchEnv('codex', settings))
  return readHttpsProxyKey(buildLaunchProxyEnv(undefined, agentEnv))
    ? { ...baseEnv, ...readAgentCaEnv(agentEnv), ...buildLaunchProxyEnv(settings, agentEnv) }
    : null
}

export function markCodexPacProxyFailed(routeKey: string | null, now = Date.now()): void {
  if (!routeKey) {
    return
  }
  if (!failedPacProxyUntil.has(routeKey) && failedPacProxyUntil.size >= MAX_FAILED_PAC_PROXIES) {
    for (const [k, until] of failedPacProxyUntil) {
      if (until <= now) {
        failedPacProxyUntil.delete(k)
      }
    }
    const oldest =
      failedPacProxyUntil.size >= MAX_FAILED_PAC_PROXIES
        ? failedPacProxyUntil.keys().next().value
        : undefined
    if (oldest !== undefined) {
      failedPacProxyUntil.delete(oldest)
    }
  }
  failedPacProxyUntil.set(routeKey, now + FAILED_PAC_PROXY_TTL_MS)
}

export function clearCodexPacProxyFailure(routeKey: string | null): void {
  if (routeKey) {
    failedPacProxyUntil.delete(routeKey)
  }
}

export function shouldRetryCodexPacProxyFailure(error: string | null): boolean {
  if (!error || isProxyAuthenticationError(error) || PROXY_AUTH_407_PATTERN.test(error)) {
    return false
  }
  return shouldRetrySystemProxyConnectionFailure(error) || RUST_PROXY_CONNECT_FAILURE.test(error)
}

async function runCodexRpcAttempts(
  plan: CodexHostProxyPlan,
  signal: AbortSignal | undefined,
  runAttempt: (env: NodeJS.ProcessEnv) => Promise<ProviderRateLimits | null>
): Promise<ProviderRateLimits | null> {
  let lastResult: ProviderRateLimits | null = abortedCodexRateLimitResult()
  for (let i = 0; i < plan.attempts.length; i += 1) {
    const attempt = plan.attempts[i]!
    lastResult = await runAttempt(attempt.env)
    if (lastResult === null) {
      return null
    }
    if (lastResult.status === 'ok') {
      clearCodexPacProxyFailure(attempt.routeKey)
      return lastResult
    }
    const retryableProxyFailure = shouldRetryCodexPacProxyFailure(lastResult.error)
    if (retryableProxyFailure && plan.fromSystemProxyLookup) {
      invalidateSystemProxyLookupCache()
    }
    if (signal?.aborted || i + 1 === plan.attempts.length || !retryableProxyFailure) {
      return lastResult
    }
    markCodexPacProxyFailed(attempt.routeKey)
  }
  return lastResult
}

/**
 * Resolves proxy env for host `codex app-server` probes (#11538):
 * - A proxy in the Codex agent env wins, as it does at launch.
 * - Explicit Orca Settings proxy keeps exact `buildConfiguredProxyEnv` precedence (beats shell env, supports SOCKS).
 * - Shell ALL_PROXY is respected (reqwest honors it, unlike Go's net/http).
 * - Otherwise forwards OS system proxy (e.g. Clash system-proxy mode), ranking permitted PAC candidates by failure history before capping attempts.
 */
export async function resolveCodexHostProxyPlan(
  baseEnv: NodeJS.ProcessEnv,
  settings: CodexUsageProxySettings | undefined,
  signal: AbortSignal | undefined,
  now = Date.now()
): Promise<CodexHostProxyPlan> {
  const agentProxyEnv = resolveCodexAgentProxyEnv(baseEnv, settings)
  if (agentProxyEnv) {
    return { attempts: [{ env: agentProxyEnv, routeKey: null, isDirect: false }] }
  }
  if (settings?.httpProxyUrl?.trim()) {
    return {
      attempts: [
        {
          env: { ...baseEnv, ...buildConfiguredProxyEnv(settings) },
          routeKey: null,
          isDirect: false
        }
      ]
    }
  }
  if (hasInheritedAllProxy(baseEnv)) {
    return { attempts: [{ env: baseEnv, routeKey: null, isDirect: false }] }
  }
  const resolved = await resolveConfiguredOrSystemProxyEnv(baseEnv, {
    settings: EMPTY_PROXY_SETTINGS,
    targetUrls: CODEX_USAGE_PROXY_PROBE_URLS,
    signal,
    cacheTtlMs: CODEX_SYSTEM_PROXY_CACHE_TTL_MS
  })
  if (resolved.source !== 'system' || !resolved.env) {
    return {
      attempts: [{ env: baseEnv, routeKey: null, isDirect: true }],
      fromSystemProxyLookup: resolved.source !== 'inherited'
    }
  }
  const candidates: CodexHostProxyAttempt[] = [resolved.env, ...resolved.fallbackEnvs].map(
    (env) => {
      const isDirect = env === baseEnv
      return { env, routeKey: isDirect ? DIRECT_ROUTE_KEY : readHttpsProxyKey(env), isDirect }
    }
  )
  // Rank the full candidate list by failure history BEFORE applying MAX_PAC_ATTEMPTS so healthy later routes are admitted.
  const healthy: CodexHostProxyAttempt[] = []
  const recentlyDead: CodexHostProxyAttempt[] = []
  for (const candidate of candidates) {
    const deadUntil = candidate.routeKey ? (failedPacProxyUntil.get(candidate.routeKey) ?? 0) : 0
    if (deadUntil > now) {
      recentlyDead.push(candidate)
    } else {
      healthy.push(candidate)
    }
  }
  const ranked = [...healthy, ...recentlyDead]
  const healthyDirect = healthy.find((entry) => entry.isDirect)
  const top = ranked.slice(0, MAX_PAC_ATTEMPTS)
  if (healthyDirect && !top.some((entry) => entry.isDirect)) {
    return {
      attempts: [...top.slice(0, MAX_PAC_ATTEMPTS - 1), healthyDirect],
      fromSystemProxyLookup: true
    }
  }
  return { attempts: top, fromSystemProxyLookup: true }
}

export async function runCodexProbeWithProxyPlan(
  codexHomePath: string | null | undefined,
  isWslProbe: boolean,
  baseEnv: NodeJS.ProcessEnv,
  networkProxySettings: CodexUsageProxySettings | undefined,
  signal: AbortSignal | undefined,
  runAttempt: (attemptEnv: NodeJS.ProcessEnv) => Promise<ProviderRateLimits | null>
): Promise<ProviderRateLimits | null> {
  const proxyPlan = isWslProbe
    ? { attempts: [{ env: baseEnv, routeKey: null, isDirect: true }] }
    : await resolveCodexHostProxyPlan(
        codexHomePath ? { ...baseEnv, CODEX_HOME: codexHomePath } : baseEnv,
        networkProxySettings,
        signal
      )
  if (signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return runCodexRpcAttempts(proxyPlan, signal, runAttempt)
}

export function codexAuthPresenceFailureMessage(
  presence: Exclude<CodexAuthPresence, 'present'>
): string {
  if (presence === 'absent') {
    return 'Codex not signed in'
  }
  return presence === 'timeout'
    ? 'Timed out while checking Codex sign-in status'
    : 'Codex sign-in status is unavailable'
}

export async function resolveManagedCodexAuthFallback(
  rejection: ProviderRateLimits,
  isWslHome: boolean,
  codexHomePath: string | null | undefined,
  signal: AbortSignal | undefined,
  readBackendUsage: () => Promise<ProviderRateLimits | null>
): Promise<ProviderRateLimits> {
  if (
    rejection.usageMetadata?.failureKind === 'usage-unavailable' ||
    isWslHome ||
    !isManagedHostCodexHome(codexHomePath)
  ) {
    return rejection
  }
  // Fall back to direct auth.json HTTP usage on managed homes if app-server hit a keyring mismatch (#59150).
  const backendResult = await readBackendUsage()
  if (signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return backendResult?.status === 'ok' ||
    backendResult?.usageMetadata?.failureKind === 'rate-limited' ||
    backendResult?.usageMetadata?.retryAtMs !== undefined
    ? backendResult
    : rejection
}
