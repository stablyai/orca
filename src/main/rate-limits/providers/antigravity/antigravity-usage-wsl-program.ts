import { join } from 'node:path'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import {
  hasAnyInheritedProxyEnv,
  readInheritedBypassRules
} from '../../../network/configured-proxy-child-env'
import {
  DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS,
  resolveConfiguredOrSystemProxyEnv
} from '../../../network/system-proxy-child-env'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { peekWslGuestEnvironment } from '../../../wsl/execution/wsl-guest-environment'
import {
  envHasLoopbackProxyUrl,
  resolveWslHostProxyGateway,
  rewriteEnvLoopbackProxyUrls
} from '../../../wsl/networking/wsl-host-proxy-gateway'
import {
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_USAGE_PROXY_PROBE_URLS
} from './antigravity-usage-command'
import type { WslAntigravityRunner } from './antigravity-usage-credential-gate'
import {
  ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON,
  ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON
} from './antigravity-usage-error'
import { resolveAntigravityHostHome } from './antigravity-usage-host-program'
import {
  emptyAntigravityProbeResult,
  runAntigravityUsageAttempts,
  type AntigravityVersionProbeResult
} from './antigravity-usage-proxy-attempts'

const SCHEME_PROXY_PAIRS = [
  ['HTTP_PROXY', 'http_proxy'],
  ['HTTPS_PROXY', 'https_proxy'],
  ['ALL_PROXY', 'all_proxy']
] as const

const readEnvCaseInsensitive = (env: NodeJS.ProcessEnv, key: string): string | undefined =>
  env[key] ?? Object.entries(env).find(([k]) => k.toUpperCase() === key.toUpperCase())?.[1]

function hasGuestGoHttpsProxy(
  guestProxyEnv: Readonly<Record<string, string>> | undefined
): boolean {
  return Boolean(guestProxyEnv?.HTTPS_PROXY?.trim() || guestProxyEnv?.https_proxy?.trim())
}

/** Pick only proxy keys from the host env so WSLENV never crosses unrelated Windows variables into the guest. */
function buildHostProxySeedEnv(
  hostEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  guestProxyEnv?: Readonly<Record<string, string>>
): NodeJS.ProcessEnv {
  const seed: NodeJS.ProcessEnv = {}
  for (const [upper, lower] of SCHEME_PROXY_PAIRS) {
    if (platform === 'win32') {
      const value = readEnvCaseInsensitive(hostEnv, upper)?.trim()
      if (value) {
        seed[upper] = value
        seed[lower] = value
      }
    } else {
      const upperValue = hostEnv[upper]?.trim()
      const lowerValue = hostEnv[lower]?.trim()
      if (upperValue) {
        seed[upper] = upperValue
      }
      if (lowerValue) {
        seed[lower] = lowerValue
      }
    }
  }
  const bypass = [
    ...new Set([
      ...readInheritedBypassRules(guestProxyEnv ?? {}, 'linux'),
      ...readInheritedBypassRules(hostEnv, platform)
    ])
  ]
  if (bypass.length > 0) {
    const joined = bypass.join(',')
    seed.NO_PROXY = joined
    seed.no_proxy = joined
  }
  return seed
}

function toWslAttemptEnv(
  attemptEnv: NodeJS.ProcessEnv,
  guestProxyEnv?: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  if (!hasAnyInheritedProxyEnv(attemptEnv)) {
    const guestNoProxy = guestProxyEnv?.NO_PROXY || guestProxyEnv?.no_proxy
    return guestNoProxy
      ? {
          ...(guestProxyEnv?.NO_PROXY ? { NO_PROXY: guestProxyEnv.NO_PROXY } : {}),
          ...(guestProxyEnv?.no_proxy ? { no_proxy: guestProxyEnv.no_proxy } : {}),
          ...ANTIGRAVITY_PROBE_ENV
        }
      : ANTIGRAVITY_PROBE_ENV
  }
  const defined: Record<string, string> = {}
  for (const [key, value] of Object.entries(attemptEnv)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  return { ...defined, ...ANTIGRAVITY_PROBE_ENV }
}

export type WslAntigravityUsageRunner = {
  runVersion: (args: readonly string[], timeoutMs: number) => Promise<AntigravityVersionProbeResult>
  runUsage: (args: readonly string[], timeoutMs: number) => Promise<AntigravityVersionProbeResult>
}

export function prepareWslAntigravityRunner(options: {
  command: string
  distro: string
  runWsl: WslAntigravityRunner
  cacheKeyRunner?: object
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  networkProxySettings?: NetworkProxySettings
  platform?: NodeJS.Platform
  signal?: AbortSignal
  now?: () => number
}): WslAntigravityUsageRunner {
  const { command, distro, runWsl } = options
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now

  const runWithEnv = (
    args: readonly string[],
    timeoutMs: number,
    env: Readonly<Record<string, string>>
  ) =>
    runWsl({
      distro,
      loginPath: 'preferred',
      program: command,
      args,
      env,
      timeoutMs,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      signal: options.signal
    })

  const runVersion: WslAntigravityUsageRunner['runVersion'] = (args, timeoutMs) =>
    runWithEnv(args, timeoutMs, ANTIGRAVITY_PROBE_ENV)

  const runUsage: WslAntigravityUsageRunner['runUsage'] = async (args, timeoutMs) => {
    const deadline = now() + timeoutMs
    const guestProxyEnv = peekWslGuestEnvironment(distro)?.proxyEnv
    if (hasGuestGoHttpsProxy(guestProxyEnv)) {
      const remainingMs = deadline - now()
      if (remainingMs <= 0) {
        return emptyAntigravityProbeResult({ timedOut: true })
      }
      return runWithEnv(args, remainingMs, { ...guestProxyEnv, ...ANTIGRAVITY_PROBE_ENV })
    }

    const rawHostEnv = await (options.resolveEnvironment
      ? options.resolveEnvironment()
      : hostShellEnvironment(true))
    if (options.signal?.aborted) {
      return emptyAntigravityProbeResult()
    }
    const hostProxySeedEnv = buildHostProxySeedEnv(rawHostEnv, platform, guestProxyEnv)
    const resolved = await resolveConfiguredOrSystemProxyEnv(hostProxySeedEnv, {
      settings: options.networkProxySettings,
      targetUrls: ANTIGRAVITY_USAGE_PROXY_PROBE_URLS,
      platform,
      signal: options.signal,
      resolveTimeoutMs: Math.min(
        DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS,
        Math.max(0, deadline - now())
      )
    })
    if (options.signal?.aborted) {
      return emptyAntigravityProbeResult()
    }
    if (resolved.source === 'unsupported-system-proxy') {
      return emptyAntigravityProbeResult({
        proxyError: ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON
      })
    }
    if (resolved.source === 'conflicting-system-proxy') {
      return emptyAntigravityProbeResult({
        proxyError: ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON
      })
    }

    const rawAttempts = [resolved.env ?? hostProxySeedEnv, ...resolved.fallbackEnvs]
    let gatewayHost: string | null = null
    if (rawAttempts.some((attempt) => envHasLoopbackProxyUrl(attempt))) {
      const wslConfigPath = join(resolveAntigravityHostHome(rawHostEnv, 'win32'), '.wslconfig')
      const gateway = await resolveWslHostProxyGateway({
        distro,
        runWsl,
        cacheKeyRunner: options.cacheKeyRunner,
        wslConfigPath,
        timeoutMs: deadline - now(),
        signal: options.signal,
        now
      })
      if (options.signal?.aborted) {
        return emptyAntigravityProbeResult()
      }
      if (gateway.mode === 'nat') {
        gatewayHost = gateway.gatewayHost
      }
    }

    const primaryAttempts: Readonly<Record<string, string>>[] = []
    const loopbackFallbacks: Readonly<Record<string, string>>[] = []
    const directFallbacks: Readonly<Record<string, string>>[] = []
    for (const attempt of rawAttempts) {
      if (!hasAnyInheritedProxyEnv(attempt)) {
        directFallbacks.push(toWslAttemptEnv(attempt, guestProxyEnv))
        continue
      }
      const normalized = toWslAttemptEnv(attempt, guestProxyEnv)
      const rewritten = gatewayHost ? rewriteEnvLoopbackProxyUrls(normalized, gatewayHost) : null
      if (rewritten) {
        primaryAttempts.push(rewritten)
        loopbackFallbacks.push(normalized)
      } else {
        primaryAttempts.push(normalized)
      }
    }

    return runAntigravityUsageAttempts({
      attempts: [...primaryAttempts, ...loopbackFallbacks, ...directFallbacks],
      deadline,
      now,
      signal: options.signal,
      runAttempt: (attemptEnv, remainingMs) => runWithEnv(args, remainingMs, attemptEnv)
    })
  }

  return { runVersion, runUsage }
}
