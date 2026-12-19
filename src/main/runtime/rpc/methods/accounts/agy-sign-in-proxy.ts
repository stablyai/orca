import { createConnection } from 'node:net'
import type { NetworkProxySettings } from '../../../../../shared/network/network-proxy'
import { resolveConfiguredOrSystemProxyEnv } from '../../../../network/system-proxy-child-env'

const ANTIGRAVITY_SIGN_IN_PROXY_PROBE_URLS = [
  'https://oauth2.googleapis.com/',
  'https://daily-cloudcode-pa.googleapis.com/'
] as const

const PROXY_CONNECT_PROBE_TIMEOUT_MS = 2_000

const DEFAULT_PROXY_PORTS: Readonly<Record<string, number>> = {
  'http:': 80,
  'https:': 443,
  'socks5:': 1080
}

export const ANTIGRAVITY_SIGN_IN_UNSUPPORTED_SYSTEM_PROXY_ERROR =
  'Google sign-in for Antigravity failed: the OS system proxy uses a protocol (SOCKS4/QUIC) that `agy` does not support. Configure an HTTP, HTTPS, or SOCKS5 proxy under Settings → Advanced → Network.'

export const ANTIGRAVITY_SIGN_IN_CONFLICTING_SYSTEM_PROXY_ERROR =
  'Google sign-in for Antigravity failed: the OS PAC proxy routes Google’s sign-in endpoints through different proxies, which `agy` cannot represent at once. Configure a single proxy under Settings → Advanced → Network.'

const definedEnv = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )

function readHttpsProxyUrl(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  if (platform === 'win32') {
    for (const [key, value] of Object.entries(env)) {
      if (key.toLowerCase() === 'https_proxy' && value?.trim()) {
        return value.trim()
      }
    }
    return undefined
  }
  return env.HTTPS_PROXY?.trim() || env.https_proxy?.trim() || undefined
}

function parseProxyEndpoint(proxyUrl: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(proxyUrl)
    const port = parsed.port ? Number(parsed.port) : DEFAULT_PROXY_PORTS[parsed.protocol]
    const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1')
    return host && port ? { host, port } : null
  } catch {
    return null
  }
}

function isProxyTcpReachable(
  host: string,
  port: number,
  signal: AbortSignal,
  timeoutMs = PROXY_CONNECT_PROBE_TIMEOUT_MS
): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host, port })
    let settled = false
    const finish = (reachable: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      socket.destroy()
      resolve(reachable)
    }
    const onAbort = (): void => finish(false)
    signal.addEventListener('abort', onAbort, { once: true })
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

async function selectReachableCandidate(
  candidates: readonly NodeJS.ProcessEnv[],
  platform: NodeJS.Platform,
  signal: AbortSignal
): Promise<NodeJS.ProcessEnv> {
  for (const candidate of candidates) {
    signal.throwIfAborted()
    const proxyUrl = readHttpsProxyUrl(candidate, platform)
    if (!proxyUrl) {
      return candidate
    }
    const endpoint = parseProxyEndpoint(proxyUrl)
    if (endpoint && (await isProxyTcpReachable(endpoint.host, endpoint.port, signal))) {
      return candidate
    }
  }
  return candidates[0]!
}

function hasExplicitEmptyHttpsProxy(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): boolean {
  let hasNonEmpty = false
  let hasEmpty = false
  for (const [key, value] of Object.entries(env)) {
    const isHttpsProxy =
      platform === 'win32'
        ? key.toLowerCase() === 'https_proxy'
        : key === 'HTTPS_PROXY' || key === 'https_proxy'
    if (!isHttpsProxy) {
      continue
    }
    if (value.trim()) {
      hasNonEmpty = true
    } else {
      hasEmpty = true
    }
  }
  return hasEmpty && !hasNonEmpty
}

/** Resolves Settings or OS system proxy env for `agy login`, probing PAC failover entries before spawn. */
export async function resolveAgySignInProxyEnv(
  baseEnv: Record<string, string>,
  settings: NetworkProxySettings,
  signal: AbortSignal,
  platform: NodeJS.Platform = process.platform
): Promise<{ env: Record<string, string>; proxyFallbackReason?: string }> {
  // Respect an explicit `HTTPS_PROXY=""` / `https_proxy=""` opt-out (e.g. per-agent launch override #43778).
  if (hasExplicitEmptyHttpsProxy(baseEnv, platform)) {
    return { env: baseEnv }
  }
  const resolved = await resolveConfiguredOrSystemProxyEnv(baseEnv, {
    settings,
    targetUrls: ANTIGRAVITY_SIGN_IN_PROXY_PROBE_URLS,
    platform,
    signal
  })
  signal.throwIfAborted()
  if (resolved.source === 'unsupported-system-proxy') {
    return { env: baseEnv, proxyFallbackReason: ANTIGRAVITY_SIGN_IN_UNSUPPORTED_SYSTEM_PROXY_ERROR }
  }
  if (resolved.source === 'conflicting-system-proxy') {
    return { env: baseEnv, proxyFallbackReason: ANTIGRAVITY_SIGN_IN_CONFLICTING_SYSTEM_PROXY_ERROR }
  }
  const primary = resolved.env ?? baseEnv
  const chosen =
    resolved.fallbackEnvs.length > 0
      ? await selectReachableCandidate([primary, ...resolved.fallbackEnvs], platform, signal)
      : primary
  signal.throwIfAborted()
  return { env: chosen === baseEnv ? baseEnv : definedEnv(chosen) }
}
