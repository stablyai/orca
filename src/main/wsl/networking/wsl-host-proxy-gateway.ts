import { isIP } from 'node:net'
import {
  normalizeProxyUrl,
  PROXY_ENV_KEYS,
  withDefaultHttpProxyScheme
} from '../../../shared/network/network-proxy'
import type { WslResult, WslSpec } from '../execution/wsl-runner'
import { readWslMirroredNetworking } from './wsl-mirrored-networking'

const GATEWAY_PROBE_TIMEOUT_MS = 3_000
const GATEWAY_CACHE_TTL_MS = 60_000
const MAX_CACHED_DISTROS = 16
// WSL 2.2+ dnsTunneling binds a port-53 DNS stub here; it never forwards host TCP proxy ports.
const WSL_DNS_TUNNEL_STUB_IP = '10.255.255.254'

type CachedGatewayEntry = {
  gatewayHost: string | null
  expiresAt: number
}

const DEFAULT_RUNNER_CACHE_KEY = {}
const gatewayCacheByRunner = new WeakMap<object, Map<string, CachedGatewayEntry>>()

/** Pure POSIX sh probe: skips WSL1 (shared loopback), reads default route gateway, then resolv.conf nameservers. */
export const WSL_HOST_GATEWAY_PROBE_SCRIPT = [
  'set -f',
  'case "$(uname -r 2>/dev/null)" in *-Microsoft) exit 0 ;; esac',
  'for ip_bin in ip /sbin/ip /usr/sbin/ip /bin/ip /usr/bin/ip; do',
  '  if out=$("$ip_bin" route show default 2>/dev/null) && [ -n "$out" ]; then',
  '    set -- $out',
  '    while [ "$#" -gt 1 ]; do',
  '      if [ "$1" = via ]; then printf "route=%s\\n" "${2%%[%]*}"; break 2; fi',
  '      shift',
  '    done',
  '    break',
  '  fi',
  'done',
  'if [ -r /etc/resolv.conf ]; then',
  '  while IFS=" \t" read -r key value _; do',
  '    if [ "$key" = nameserver ] && [ -n "$value" ]; then',
  '      printf "resolv=%s\\n" "${value%%[%]*}"',
  '    fi',
  '  done < /etc/resolv.conf',
  'fi'
].join('\n')

export function isLoopbackProxyHostname(hostname: string): boolean {
  const bare =
    hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1).toLowerCase()
      : hostname.toLowerCase()
  return (
    bare === 'localhost' ||
    bare === 'localhost.' ||
    bare.endsWith('.localhost') ||
    bare.endsWith('.localhost.') ||
    bare === '::1' ||
    (isIP(bare) === 4 && bare.startsWith('127.'))
  )
}

/** Accept only private, link-local, or CGNAT host gateway IPs so loopback proxy credentials never rewrite to public addresses. */
export function isUsableWslHostGatewayIp(rawIp: string): boolean {
  const ip = rawIp.trim()
  if (!ip || ip === WSL_DNS_TUNNEL_STUB_IP) {
    return false
  }
  const family = isIP(ip)
  if (family === 4) {
    const [a = -1, b = -1] = ip.split('.').map(Number)
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    )
  }
  if (family === 6) {
    const firstHextet = Number.parseInt(ip.split(':')[0] || '0', 16)
    return (
      (firstHextet >= 0xfc00 && firstHextet <= 0xfdff) ||
      (firstHextet >= 0xfe80 && firstHextet <= 0xfebf)
    )
  }
  return false
}

export function parseWslHostGatewayOutput(stdout: string): string | null {
  const routeCandidates: string[] = []
  const resolvCandidates: string[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith('route=')) {
      routeCandidates.push(line.slice('route='.length).trim())
    } else if (line.startsWith('resolv=')) {
      resolvCandidates.push(line.slice('resolv='.length).trim())
    }
  }
  for (const candidate of [...routeCandidates, ...resolvCandidates]) {
    if (isUsableWslHostGatewayIp(candidate)) {
      return candidate
    }
  }
  return null
}

export function rewriteWslLoopbackProxyUrl(rawProxyUrl: string, gatewayHost: string): string {
  const trimmed = rawProxyUrl.trim()
  if (!trimmed || !isUsableWslHostGatewayIp(gatewayHost)) {
    return rawProxyUrl
  }
  let parsed: URL
  try {
    parsed = new URL(withDefaultHttpProxyScheme(trimmed))
  } catch {
    return rawProxyUrl
  }
  if (!isLoopbackProxyHostname(parsed.hostname)) {
    return rawProxyUrl
  }
  parsed.hostname = gatewayHost.includes(':') ? `[${gatewayHost}]` : gatewayHost
  const normalized = normalizeProxyUrl(parsed.toString())
  return normalized.ok && normalized.value ? normalized.value : rawProxyUrl
}

export function envHasLoopbackProxyUrl(env: Readonly<Record<string, string | undefined>>): boolean {
  for (const key of PROXY_ENV_KEYS) {
    const raw = env[key]?.trim()
    if (!raw) {
      continue
    }
    try {
      if (isLoopbackProxyHostname(new URL(withDefaultHttpProxyScheme(raw)).hostname)) {
        return true
      }
    } catch {
      continue
    }
  }
  return false
}

export function rewriteEnvLoopbackProxyUrls(
  env: Readonly<Record<string, string>>,
  gatewayHost: string
): Record<string, string> | null {
  const next: Record<string, string> = { ...env }
  let changed = false
  for (const key of PROXY_ENV_KEYS) {
    const current = next[key]
    if (!current) {
      continue
    }
    const rewritten = rewriteWslLoopbackProxyUrl(current, gatewayHost)
    if (rewritten !== current) {
      next[key] = rewritten
      changed = true
    }
  }
  return changed ? next : null
}

export type WslHostProxyGatewayResolution =
  | { mode: 'mirrored' }
  | { mode: 'nat'; gatewayHost: string | null }
  | { mode: 'unverified' }

export type WslGatewayProbeRunner = (
  spec: WslSpec
) => Promise<Pick<WslResult, 'code' | 'stdout' | 'timedOut'>>

export async function resolveWslHostProxyGateway(options: {
  distro: string
  runWsl: WslGatewayProbeRunner
  cacheKeyRunner?: object
  wslConfigPath?: string
  timeoutMs?: number
  signal?: AbortSignal
  now?: () => number
}): Promise<WslHostProxyGatewayResolution> {
  if (await readWslMirroredNetworking(options.wslConfigPath)) {
    return { mode: 'mirrored' }
  }
  if (options.signal?.aborted) {
    return { mode: 'unverified' }
  }
  const now = options.now ?? Date.now
  const runnerKey = options.cacheKeyRunner ?? DEFAULT_RUNNER_CACHE_KEY
  const distroKey = options.distro.trim().toLowerCase()
  const runnerCache = gatewayCacheByRunner.get(runnerKey)
  const cached = runnerCache?.get(distroKey)
  if (cached && now() < cached.expiresAt) {
    return { mode: 'nat', gatewayHost: cached.gatewayHost }
  }
  const budgetMs = Math.min(
    GATEWAY_PROBE_TIMEOUT_MS,
    Math.max(1, options.timeoutMs ?? GATEWAY_PROBE_TIMEOUT_MS)
  )
  const probe = await options.runWsl({
    distro: options.distro,
    loginPath: 'none',
    script: WSL_HOST_GATEWAY_PROBE_SCRIPT,
    timeoutMs: budgetMs,
    maxOutputBytes: 4096,
    signal: options.signal
  })
  if (options.signal?.aborted || probe.timedOut || probe.code !== 0) {
    return { mode: 'unverified' }
  }
  const gatewayHost = parseWslHostGatewayOutput(probe.stdout)
  const nextCache = runnerCache ?? new Map<string, CachedGatewayEntry>()
  gatewayCacheByRunner.set(runnerKey, nextCache)
  if (!nextCache.has(distroKey) && nextCache.size >= MAX_CACHED_DISTROS) {
    const oldest = nextCache.keys().next().value
    if (oldest !== undefined) {
      nextCache.delete(oldest)
    }
  }
  nextCache.set(distroKey, { gatewayHost, expiresAt: now() + GATEWAY_CACHE_TTL_MS })
  return { mode: 'nat', gatewayHost }
}
