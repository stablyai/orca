import { request } from 'node:http'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../../shared/agent-accounts/local-account-runtime'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityNoUsageYetReading } from '../../../../shared/agent-usage/rate-limits/antigravity-statusline-usage'
import { hasWindowsOrPrepaidBalance } from '../../../../shared/agent-usage/display/usage-provider-windows'
import { withoutResetWindows } from '../../service/service-result-policy'
import { scanPlatformListeningPorts } from '../../../ports/local-workspace-platform-port-scanner'
import type { RawListeningPort } from '../../../ports/local-workspace-port-scan-state'
import {
  parseAntigravityQuotaSummary,
  parseAntigravityUserStatusQuota,
  type AntigravityQuotaReading
} from './antigravity-user-status-quota'

// Why not `agy -p /usage`: headless agy runs outside ACP have been reported to get Google accounts
// flagged (upstream #50137). A running `agy acp` already serves its own quota summary (weekly + 5h)
// and user status on loopback without needing a token; read that.
const QUOTA_SUMMARY_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary'
const USER_STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus'
const USER_STATUS_TIMEOUT_MS = 3000
const USER_STATUS_MAX_BYTES = 4 * 1024 * 1024
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export type AntigravityLiveAcpDependencies = {
  /** Injected so tests skip the platform port scan. */
  listListeners?: () => Promise<RawListeningPort[]>
  /** Injected so tests answer RetrieveUserQuotaSummary without a running agy. */
  postQuotaSummary?: (port: number, signal?: AbortSignal) => Promise<unknown>
  /** Injected so tests answer GetUserStatus (fallback) without a running agy. */
  postUserStatus?: (port: number, signal?: AbortSignal) => Promise<unknown>
  /** Optional set of allowed agy PIDs (e.g. Orca-managed sessions). */
  allowedPids?: ReadonlySet<number>
  now?: () => number
}

export type FetchAntigravityLiveAcpOptions = AntigravityLiveAcpDependencies & {
  signal?: AbortSignal
  /** Accepted for callers shared with network providers. Loopback reads are direct. */
  networkProxySettings?: NetworkProxySettings
  target?: LocalAccountRuntimeTarget
  /** Returned as-is while no agy runs, so the last reading stays until its window resets. */
  previous?: ProviderRateLimits | null
  accountSwitchingEnabled?: () => boolean
  // Accepted for compatibility with upstream callers and tests; loopback reads ignore them.
  beforeUsage?: unknown
  refreshProxy?: boolean
  resolveEnvironment?: unknown
  runCommand?: unknown
  runWslCommand?: unknown
  resolveCommand?: unknown
  isWslDistroRunning?: unknown
  checkCredentialPresence?: unknown
  platform?: NodeJS.Platform
}

function unavailable(
  message: string,
  failureKind: UsageRateLimitFailureKind,
  now: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: now,
    error: message,
    status: 'unavailable',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

function isAgyProcess(name: string | undefined): boolean {
  return name !== undefined && /^agy(\.exe)?$/i.test(name.trim())
}

function isAgyAcpListener(listener: RawListeningPort): boolean {
  // When commandLine is available, skip interactive TUI `agy` listeners (they require a CSRF token)
  // and only target `agy acp` processes.
  if (listener.commandLine !== undefined && listener.commandLine.trim() !== '') {
    return /\bacp\b/i.test(listener.commandLine)
  }
  return true
}

/** Loopback endpoints held by running `agy acp` processes. */
export function selectAgyStatusEndpoints(
  listeners: readonly RawListeningPort[],
  allowedPids?: ReadonlySet<number>
): { host: string; port: number }[] {
  const seen = new Set<string>()
  const endpoints: { host: string; port: number }[] = []
  for (const listener of listeners) {
    if (
      !isAgyProcess(listener.processName) ||
      !LOOPBACK_HOSTS.has(listener.host) ||
      !isAgyAcpListener(listener) ||
      (allowedPids && (listener.pid === undefined || !allowedPids.has(listener.pid)))
    ) {
      continue
    }
    const host = listener.host.replace(/^\[|\]$/g, '')
    const key = `${host}:${listener.port}`
    if (!seen.has(key)) {
      seen.add(key)
      endpoints.push({ host, port: listener.port })
    }
  }
  return endpoints
}

/** Loopback ports held by running `agy acp` processes. */
export function selectAgyStatusPorts(
  listeners: readonly RawListeningPort[],
  allowedPids?: ReadonlySet<number>
): number[] {
  return [...new Set(selectAgyStatusEndpoints(listeners, allowedPids).map((ep) => ep.port))]
}

async function listListeners(): Promise<RawListeningPort[]> {
  return (await scanPlatformListeningPorts({ requireMetadata: true })).ports
}

function postLocalLanguageServerRpc(
  port: number,
  path: string,
  signal?: AbortSignal,
  host = '127.0.0.1'
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeout: USER_STATUS_TIMEOUT_MS,
        signal
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > USER_STATUS_MAX_BYTES) {
            req.destroy(new Error('agy status response too large'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`agy status answered ${res.statusCode}`))
            return
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (error) {
            reject(error)
          }
        })
        res.on('error', reject)
      }
    )
    req.on('timeout', () => req.destroy(new Error('agy status timed out')))
    req.on('error', reject)
    req.end('{}')
  })
}

function postQuotaSummary(port: number, signal?: AbortSignal, host?: string): Promise<unknown> {
  return postLocalLanguageServerRpc(port, QUOTA_SUMMARY_PATH, signal, host)
}

function postUserStatus(port: number, signal?: AbortSignal, host?: string): Promise<unknown> {
  return postLocalLanguageServerRpc(port, USER_STATUS_PATH, signal, host)
}

// Run on the execution owner's machine; a remote workspace's host reads its own agy.
export async function fetchLiveAntigravityAcpRateLimits(
  options: FetchAntigravityLiveAcpOptions = {}
): Promise<ProviderRateLimits> {
  const target = options.target ?? { runtime: 'host', wslDistro: null }
  const result = await readAntigravityUsage(options, target)
  if (result.usageMetadata?.failureKind === 'cli-unavailable' && options.previous) {
    const now = (options.now ?? Date.now)()
    if (hasWindowsOrPrepaidBalance(withoutResetWindows(options.previous, now))) {
      return options.previous
    }
  }
  return {
    ...result,
    usageMetadata: { ...result.usageMetadata, authProvenance: localAccountRuntimeTargetKey(target) }
  }
}

function buildOkResult(
  reading: AntigravityQuotaReading,
  now: number,
  includeEvidence = false
): ProviderRateLimits {
  if (reading.noUsageYet || reading.buckets.length === 0) {
    const empty = antigravityNoUsageYetReading(now, 'cli')
    return {
      ...empty,
      ...(reading.planType ? { planType: reading.planType } : {}),
      ...(reading.email
        ? { usageMetadata: { ...empty.usageMetadata, account: { id: null, email: reading.email } } }
        : {})
    }
  }
  return {
    provider: 'antigravity',
    session: reading.session,
    weekly: reading.weekly,
    buckets: reading.buckets,
    ...(reading.planType ? { planType: reading.planType } : {}),
    updatedAt: now,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      lastSuccessfulSource: 'cli',
      credentialSource: 'antigravity-cli',
      ...(reading.email ? { account: { id: null, email: reading.email } } : {}),
      ...(includeEvidence && reading.quota ? { antigravityQuota: reading.quota } : {})
    }
  }
}

async function readAntigravityUsage(
  options: FetchAntigravityLiveAcpOptions,
  target: LocalAccountRuntimeTarget
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  if (target.runtime === 'wsl') {
    return unavailable(
      'Antigravity usage is read from agy running on this machine, not inside WSL.',
      'usage-unavailable',
      now()
    )
  }
  options.signal?.throwIfAborted()
  let endpoints: { host: string; port: number }[]
  try {
    endpoints = selectAgyStatusEndpoints(
      await (options.listListeners ?? listListeners)(),
      options.allowedPids
    )
  } catch {
    return unavailable(
      'Antigravity usage is not available. Orca could not list running agy processes.',
      'cli-unavailable',
      now()
    )
  }
  if (endpoints.length === 0) {
    return unavailable(
      'Antigravity usage updates while an Antigravity chat or interactive agy session is running.',
      'cli-unavailable',
      now()
    )
  }
  // When a test injects only postUserStatus, skip RetrieveUserQuotaSummary so legacy GetUserStatus tests work directly.
  const quotaPost = options.postQuotaSummary
    ? (ep: { host: string; port: number }) => options.postQuotaSummary!(ep.port, options.signal)
    : options.postUserStatus
      ? null
      : (ep: { host: string; port: number }) => postQuotaSummary(ep.port, options.signal, ep.host)
  const userStatusPost = options.postUserStatus
    ? (ep: { host: string; port: number }) => options.postUserStatus!(ep.port, options.signal)
    : (ep: { host: string; port: number }) => postUserStatus(ep.port, options.signal, ep.host)
  for (const endpoint of endpoints) {
    if (options.signal?.aborted) {
      break
    }
    // agy also holds a TLS port and others that refuse this route; try each until one answers.
    if (quotaPost) {
      const summaryPayload = await quotaPost(endpoint).catch(() => null)
      const summary = summaryPayload ? parseAntigravityQuotaSummary(summaryPayload) : null
      if (summary) {
        if (summary.noUsageYet || summary.buckets.length > 0) {
          // Optionally grab account email/plan from GetUserStatus on the same local port if available.
          const userStatusPayload = await userStatusPost(endpoint).catch(() => null)
          const userStatus = userStatusPayload
            ? parseAntigravityUserStatusQuota(userStatusPayload)
            : null
          return buildOkResult(
            {
              ...summary,
              ...(userStatus?.email ? { email: userStatus.email } : {}),
              ...(userStatus?.planType ? { planType: userStatus.planType } : {})
            },
            now(),
            options.accountSwitchingEnabled?.() === true
          )
        }
      }
    }
    const payload = await userStatusPost(endpoint).catch(() => null)
    const reading = payload ? parseAntigravityUserStatusQuota(payload) : null
    if (!reading) {
      continue
    }
    return buildOkResult(reading, now())
  }
  return unavailable(
    'Antigravity usage is not available. The running agy did not report its quota.',
    'usage-unavailable',
    now()
  )
}
