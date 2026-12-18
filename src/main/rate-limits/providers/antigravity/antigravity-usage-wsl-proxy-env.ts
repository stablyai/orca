import {
  normalizeNoProxyRules,
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../../../shared/network/network-proxy'
import { readInheritedBypassRules } from '../../../network/configured-proxy-child-env'
import {
  DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS,
  resolveConfiguredOrSystemProxyEnv
} from '../../../network/system-proxy-child-env'
import { shouldRetrySystemProxyConnectionFailure } from '../../../network/system-proxy-pac-rules'
import {
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_PROXY_PROBE_URLS
} from './antigravity-usage-command'
import {
  ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON,
  ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON,
  stderrShowsInteractiveSignIn
} from './antigravity-usage-error'
import type { AntigravityVersionProbeResult } from './antigravity-usage-host-program'
import { parseAntigravityUsageStdout, stdoutShowsModelTurn } from './antigravity-usage-response'

// Warm agy /usage reads take ~2.1–2.6s; skip failover spawns that cannot finish before the deadline.
export const MIN_PROXY_FAILOVER_REMAINING_MS = 3_000
const GUEST_PROXY_KEY_SET = new Set<string>(PROXY_ENVIRONMENT_KEYS)
const EMPTY_PROBE = { code: null, signal: null, stdout: '', stderr: '', timedOut: false } as const

type EnvRecord = Readonly<Record<string, string>>
export type WslUsageProbeResult = AntigravityVersionProbeResult & { environmentResolved?: boolean }
export type WslAttemptKind = 'proxy' | 'rewritten' | 'loopback' | 'direct'
export type WslTaggedAttempt = { kind: WslAttemptKind; env: EnvRecord; hinted?: boolean }

export const emptyWslProbeResult = (o?: Partial<WslUsageProbeResult>): WslUsageProbeResult => ({
  ...EMPTY_PROBE,
  ...o
})
export const hasGoHttpsProxy = (env?: Readonly<Record<string, string | undefined>>) =>
  Boolean(env?.HTTPS_PROXY?.trim() || env?.https_proxy?.trim())
export const sameEnvRecord = (a?: EnvRecord, b?: EnvRecord) =>
  Object.keys(a ?? {}).length === Object.keys(b ?? {}).length &&
  Object.entries(a ?? {}).every(([k, v]) => b?.[k] === v)
export const isRetryableProxyFailure = (r: WslUsageProbeResult): boolean =>
  !r.timedOut &&
  r.code !== 0 &&
  r.environmentResolved !== false &&
  !stdoutShowsModelTurn(r.stdout) &&
  parseAntigravityUsageStdout(r.stdout) === null &&
  !stderrShowsInteractiveSignIn(r.stderr) &&
  shouldRetrySystemProxyConnectionFailure(`${r.stdout}\n${r.stderr}`)

export function buildCasePreservingWslProxyScript(
  env: EnvRecord
): { script: string; env: Record<string, string> } | null {
  const seen = new Map<string, string>()
  const entries = Object.entries(env)
  if (
    !entries.some(([k, v]) => {
      const prev = seen.get(k.toUpperCase())
      seen.set(k.toUpperCase(), v)
      return prev !== undefined && prev !== v
    })
  ) {
    return null
  }
  const carrierEnv: Record<string, string> = {}
  const assigns: string[] = []
  const carriers: string[] = []
  for (const [key, value] of entries) {
    if (!GUEST_PROXY_KEY_SET.has(key)) {
      carrierEnv[key] = value
    } else {
      const carrier = `TOPO_WSL_PROXY_${carriers.length}`
      carrierEnv[carrier] = value
      assigns.push(`export ${key}="$${carrier}"`)
      carriers.push(carrier)
    }
  }
  return carriers.length > 0
    ? { script: `${assigns.join('; ')}; unset ${carriers.join(' ')}; exec "$@"`, env: carrierEnv }
    : null
}

export function buildHostProxySeedEnv(
  hostEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  guestProxyEnv?: EnvRecord
): NodeJS.ProcessEnv {
  const seed: NodeJS.ProcessEnv = {}
  const winHttps =
    platform === 'win32'
      ? hostEnv.HTTPS_PROXY?.trim() ||
        Object.entries(hostEnv).find(
          ([k, v]) => k.toUpperCase() === 'HTTPS_PROXY' && v?.trim()
        )?.[1]
      : undefined
  if (winHttps?.trim()) {
    seed.HTTPS_PROXY = seed.https_proxy = winHttps.trim()
  } else if (platform !== 'win32') {
    for (const k of ['HTTPS_PROXY', 'https_proxy'] as const) {
      if (hostEnv[k]?.trim()) {
        seed[k] = hostEnv[k]!.trim()
      }
    }
  }
  const bypass = [
    ...new Set([
      ...[guestProxyEnv?.NO_PROXY, guestProxyEnv?.no_proxy].flatMap((v) =>
        normalizeNoProxyRules(v).split(';').filter(Boolean)
      ),
      ...readInheritedBypassRules(hostEnv, platform)
    ])
  ]
  if (bypass.length) {
    seed.NO_PROXY = seed.no_proxy = bypass.join(',')
  }
  return seed
}

export const toWslAttemptEnv = (attemptEnv: NodeJS.ProcessEnv, guest?: EnvRecord): EnvRecord => ({
  ...(hasGoHttpsProxy(attemptEnv)
    ? Object.fromEntries(
        Object.entries(attemptEnv).filter((e): e is [string, string] => e[1] !== undefined)
      )
    : {
        ...(guest?.NO_PROXY ? { NO_PROXY: guest.NO_PROXY } : {}),
        ...(guest?.no_proxy ? { no_proxy: guest.no_proxy } : {})
      }),
  ...ANTIGRAVITY_PROBE_ENV
})

export async function resolveWslHostProxyAttempts(
  baseEnv: NodeJS.ProcessEnv,
  opts: {
    settings?: NetworkProxySettings
    platform: NodeJS.Platform
    signal?: AbortSignal
    remainingMs: number
  }
): Promise<
  { ok: true; attempts: NodeJS.ProcessEnv[] } | { ok: false; result: WslUsageProbeResult }
> {
  if (opts.remainingMs <= 0) {
    return { ok: false, result: emptyWslProbeResult({ timedOut: true }) }
  }
  const resolved = await resolveConfiguredOrSystemProxyEnv(baseEnv, {
    settings: opts.settings,
    targetUrls: ANTIGRAVITY_USAGE_PROXY_PROBE_URLS,
    platform: opts.platform,
    signal: opts.signal,
    resolveTimeoutMs: Math.min(DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS, opts.remainingMs)
  })
  if (opts.signal?.aborted) {
    return { ok: false, result: emptyWslProbeResult() }
  }
  const fatal =
    resolved.source === 'unsupported-system-proxy'
      ? ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON
      : resolved.source === 'conflicting-system-proxy'
        ? ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON
        : null
  return fatal
    ? { ok: false, result: emptyWslProbeResult({ proxyError: fatal }) }
    : { ok: true, attempts: [resolved.env ?? baseEnv, ...resolved.fallbackEnvs] }
}

export async function runWslUsageAttempts(options: {
  attempts: readonly WslTaggedAttempt[]
  deadline: number
  now: () => number
  signal?: AbortSignal
  onSuccess?: (kind: WslAttemptKind) => void
  onHintFailed?: () => void
  runAttempt: (attempt: EnvRecord, remainingMs: number) => Promise<WslUsageProbeResult>
}): Promise<WslUsageProbeResult> {
  const { attempts, deadline, now, signal, onSuccess, onHintFailed, runAttempt } = options
  let result = emptyWslProbeResult({ timedOut: true })
  let sawModelTurn = false
  for (let i = 0; i < attempts.length; i += 1) {
    const remainingMs = deadline - now()
    if (i === 0 ? remainingMs <= 0 : remainingMs < MIN_PROXY_FAILOVER_REMAINING_MS) {
      break
    }
    const isLast = i + 1 === attempts.length
    const attempt = attempts[i]!
    // Split budget for unhinted NAT/loopback attempts (firewall/handshake stall) or hinted direct ahead of proxies.
    const hintedDirect = Boolean(attempt.hinted && attempt.kind === 'direct')
    const splitTimeout =
      !isLast &&
      ((!attempt.hinted && (attempt.kind === 'rewritten' || attempt.kind === 'loopback')) ||
        hintedDirect)
    const reserve = MIN_PROXY_FAILOVER_REMAINING_MS * (attempts.length - i - 1)
    const cap = Math.max(MIN_PROXY_FAILOVER_REMAINING_MS, Math.min(15_000, remainingMs - reserve))
    result = await runAttempt(attempt.env, splitTimeout ? Math.min(remainingMs, cap) : remainingMs)
    sawModelTurn ||= stdoutShowsModelTurn(result.stdout)
    const hasReading = parseAntigravityUsageStdout(result.stdout) !== null
    if (hasReading && !sawModelTurn) {
      onSuccess?.(attempt.kind)
    } else if (attempt.hinted && !signal?.aborted) {
      onHintFailed?.()
    }
    if (
      isLast ||
      signal?.aborted ||
      result.code === 0 ||
      hasReading ||
      result.environmentResolved === false ||
      sawModelTurn ||
      stderrShowsInteractiveSignIn(result.stderr) ||
      (result.timedOut && !splitTimeout) ||
      (!result.timedOut &&
        !hintedDirect &&
        !shouldRetrySystemProxyConnectionFailure(`${result.stdout}\n${result.stderr}`))
    ) {
      break
    }
  }
  return sawModelTurn ? { ...result, sawModelTurn: true } : result
}
