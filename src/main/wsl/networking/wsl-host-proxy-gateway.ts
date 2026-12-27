import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  normalizeProxyUrl,
  PROXY_ENV_KEYS,
  withDefaultHttpProxyScheme,
  withExplicitProxyPort
} from '../../../shared/network/network-proxy'
import { abortSignalWithTimeout } from '../../lib/abort-signal-with-timeout'
import type { WslResult, WslSpec } from '../execution/wsl-runner'
import { readWslMirroredNetworking } from './wsl-mirrored-networking'

const GATEWAY_PROBE_TIMEOUT_MS = 3_000
// Exceeds all passive poll intervals (90s, 5m, 15m); WSL2 NAT gateway stays fixed until VM restart.
const GATEWAY_CACHE_TTL_MS = 30 * 60_000
const GATEWAY_FAILURE_COOLDOWN_MS = 60_000
const MAX_CACHED_DISTROS = 16

export type WslHostProxyGateway = { host: string; verifiedByRoute: boolean }

type CachedEntry = { gateway: WslHostProxyGateway | null; verified: boolean; expiresAt: number }
const DEFAULT_CACHE_KEY = {}
const gatewayCacheByRunner = new WeakMap<object, Map<string, CachedEntry>>()
const inFlightByRunner = new WeakMap<object, Map<string, Promise<WslHostProxyGatewayResolution>>>()

/** Pure POSIX sh probe: skips WSL1, reads default route+device via ip or /proc/net/route, then resolv.conf. */
export const WSL_HOST_GATEWAY_PROBE_SCRIPT = [
  'set -f',
  'case "$(uname -r 2>/dev/null)" in *-Microsoft) exit 0 ;; esac',
  'for b in ip /sbin/ip /usr/sbin/ip /bin/ip /usr/bin/ip; do if out=$("$b" route show default 2>/dev/null) && [ -n "$out" ]; then printf "%s\\n" "$out" | while IFS= read -r l; do gw=""; dev=""; set -- $l; while [ "$#" -gt 1 ]; do [ "$1" = via ] && [ -z "$gw" ] && gw="${2%%[%]*}"; [ "$1" = dev ] && [ -z "$dev" ] && dev="$2"; shift; done; [ -n "$gw" ] && printf "route=%s@%s\\n" "$gw" "$dev"; done; break; fi; done',
  '[ -r /proc/net/route ] && while IFS=" \t" read -r i d g f _ || [ -n "$i" ]; do [ "$d" = 00000000 ] && [ -n "$g" ] && printf "proc_route=%s:%s@%s\\n" "$g" "$f" "$i"; done < /proc/net/route',
  '[ -r /etc/resolv.conf ] && while IFS=" \t" read -r k v _ || [ -n "$k" ]; do [ "$k" = nameserver ] && [ -n "$v" ] && printf "resolv=%s\\n" "${v%%[%]*}"; done < /etc/resolv.conf',
  'exit 0'
].join('\n')

function parseProcNetRouteGateway(entry: string): { ip: string; dev: string } | null {
  const [routePart = '', dev = ''] = entry.split('@')
  const [gw = '', flags = ''] = routePart.split(':')
  const ok =
    /^[0-9a-fA-F]{8}$/.test(gw) &&
    /^[0-9a-fA-F]+$/.test(flags) &&
    (Number.parseInt(flags, 16) & 3) === 3
  return ok
    ? { ip: [6, 4, 2, 0].map((o) => Number.parseInt(gw.slice(o, o + 2), 16)).join('.'), dev }
    : null
}

function isLoopbackProxyHostname(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return (
    /^(?:.+\.)?localhost\.?$/.test(bare) ||
    bare === '::1' ||
    /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(bare) ||
    bare.startsWith('::ffff:127.') ||
    (isIP(bare) === 4 && bare.startsWith('127.'))
  )
}

// Reject public IPs, WSL 2.2+ dnsTunneling stub (10.255.255.254), and zone-dependent fe80::.
export function isUsableWslHostGatewayIp(rawIp: string): boolean {
  const ip = rawIp.trim()
  const family = ip && ip !== '10.255.255.254' ? isIP(ip) : 0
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
  const first = family === 6 ? Number.parseInt(ip.split(':')[0] || '0', 16) : -1
  return first >= 0xfc00 && first <= 0xfdff
}

export function parseWslHostGatewayOutput(stdout: string): WslHostProxyGateway | null {
  const routes: { ip: string; dev: string }[] = []
  const resolv: string[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('route=')) {
      const [ip = '', dev = ''] = line.slice(6).trim().split('@')
      routes.push({ ip: ip.trim(), dev: dev.trim() })
    } else if (line.startsWith('proc_route=')) {
      const parsed = parseProcNetRouteGateway(line.slice(11).trim())
      if (parsed) {
        routes.push(parsed)
      }
    } else if (line.startsWith('resolv=')) {
      resolv.push(line.slice(7).trim())
    }
  }
  const route =
    routes.find((r) => r.dev === 'eth0' && isUsableWslHostGatewayIp(r.ip)) ??
    routes.find((r) => isUsableWslHostGatewayIp(r.ip))
  const host = route ? route.ip : resolv.find(isUsableWslHostGatewayIp)
  return host ? { host, verifiedByRoute: Boolean(route && route.dev === 'eth0') } : null
}

function parseProxyUrl(raw: string | undefined): URL | null {
  try {
    return raw?.trim() ? new URL(withDefaultHttpProxyScheme(raw.trim())) : null
  } catch {
    return null
  }
}

export const envHasLoopbackHttpsProxyUrl = (env: Readonly<Record<string, string | undefined>>) => {
  const parsed = parseProxyUrl(env.HTTPS_PROXY?.trim() || env.https_proxy?.trim())
  return parsed !== null && isLoopbackProxyHostname(parsed.hostname)
}

export function rewriteEnvLoopbackProxyUrls(
  env: Readonly<Record<string, string>>,
  gateway: WslHostProxyGateway
): Record<string, string> | null {
  if (!isUsableWslHostGatewayIp(gateway.host)) {
    return null
  }
  const loopbackEntries = PROXY_ENV_KEYS.map((key) => ({
    key,
    parsed: parseProxyUrl(env[key])
  })).filter((e): e is { key: (typeof PROXY_ENV_KEYS)[number]; parsed: URL } =>
    Boolean(e.parsed && isLoopbackProxyHostname(e.parsed.hostname))
  )
  // Never send proxy credentials to a non-eth0 route or unverified /etc/resolv.conf nameserver.
  if (
    !gateway.verifiedByRoute &&
    loopbackEntries.some(({ parsed }) => parsed.username || parsed.password)
  ) {
    return null
  }
  const next: Record<string, string> = { ...env }
  const host = gateway.host.includes(':') ? `[${gateway.host}]` : gateway.host
  let changed = false
  for (const { key, parsed } of loopbackEntries) {
    parsed.hostname = host
    const normalized = normalizeProxyUrl(parsed.toString())
    const proxyUrl = withExplicitProxyPort(normalized.value)
    if (proxyUrl && proxyUrl !== next[key]) {
      next[key] = proxyUrl
      changed = true
    }
  }
  return changed ? next : null
}

export type WslHostProxyGatewayResolution =
  | { mode: 'mirrored' }
  | { mode: 'nat'; gateway: WslHostProxyGateway | null }
  | { mode: 'unverified' }

type GatewayRes = WslHostProxyGatewayResolution
type WslProbeRun = (
  spec: WslSpec
) => Promise<Pick<WslResult, 'code' | 'stdout' | 'timedOut' | 'outputTruncated'>>

const getRunnerMap = <V>(store: WeakMap<object, Map<string, V>>, key: object) => {
  const map = store.get(key) ?? new Map<string, V>()
  store.set(key, map)
  return map
}

const waitCaller = (p: Promise<GatewayRes>, timeoutMs?: number, signal?: AbortSignal) => {
  const ms = Math.min(GATEWAY_PROBE_TIMEOUT_MS, timeoutMs ?? GATEWAY_PROBE_TIMEOUT_MS)
  return waitForPromiseWithSignal(p, abortSignalWithTimeout(signal, ms)).catch((): GatewayRes => ({
    mode: 'unverified'
  }))
}

export function wslConfigSelectsNonNatNetworking(text: string): boolean {
  const modes: Record<string, string> = {}
  let section = ''
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    const hdr = /^\[([^\]]+)\]$/.exec(line)
    const m = hdr ? null : /^networkingmode\s*=\s*"?([A-Za-z]+)"?$/i.exec(line)
    if (hdr) {
      section = hdr[1].trim().toLowerCase()
    } else if (m && (section === 'wsl2' || section === 'experimental')) {
      modes[section] = m[1].toLowerCase()
    }
  }
  const mode = modes.wsl2 ?? modes.experimental
  return Boolean(mode && mode !== 'nat' && mode !== 'mirrored')
}

export async function resolveWslHostProxyGateway(options: {
  distro: string
  runWsl: WslProbeRun
  cacheKeyRunner?: object
  wslConfigPath?: string
  refresh?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  now?: () => number
}): Promise<GatewayRes> {
  if (options.signal?.aborted || (options.timeoutMs !== undefined && options.timeoutMs <= 0)) {
    return { mode: 'unverified' }
  }
  if (await readWslMirroredNetworking(options.wslConfigPath)) {
    return { mode: 'mirrored' }
  }
  const cfgPath = options.wslConfigPath ?? join(process.env.USERPROFILE || homedir(), '.wslconfig')
  const nonNat = await readFile(cfgPath, 'utf8').then(wslConfigSelectsNonNatNetworking, () => false)
  if (nonNat || options.signal?.aborted) {
    return { mode: 'unverified' }
  }
  const now = options.now ?? Date.now
  const runnerKey = options.cacheKeyRunner ?? DEFAULT_CACHE_KEY
  const distroKey = options.distro.trim().toLowerCase()
  const cache = getRunnerMap(gatewayCacheByRunner, runnerKey)
  const cached = cache.get(distroKey)
  if (!options.refresh && cached && now() < cached.expiresAt) {
    return cached.verified ? { mode: 'nat', gateway: cached.gateway } : { mode: 'unverified' }
  }
  const inFlight = getRunnerMap(inFlightByRunner, runnerKey)
  const existing = !options.refresh ? inFlight.get(distroKey) : undefined
  if (existing) {
    return waitCaller(existing, options.timeoutMs, options.signal)
  }
  // Decouple shared probe from caller signal/starved budget and guard cache writes by probe ownership.
  const probePromise: Promise<GatewayRes> = Promise.resolve().then(async () => {
    let gateway: WslHostProxyGateway | null = null
    let ok = false
    try {
      const probe = await options.runWsl({
        distro: options.distro,
        loginPath: 'none',
        shell: 'sh',
        script: WSL_HOST_GATEWAY_PROBE_SCRIPT,
        timeoutMs: GATEWAY_PROBE_TIMEOUT_MS,
        maxOutputBytes: 4096
      })
      ok = !probe.timedOut && !probe.outputTruncated && probe.code === 0
      gateway = ok ? parseWslHostGatewayOutput(probe.stdout) : null
    } catch {
      ok = false
    }
    if (inFlight.get(distroKey) === probePromise) {
      inFlight.delete(distroKey)
      if (!cache.has(distroKey) && cache.size >= MAX_CACHED_DISTROS) {
        cache.delete(cache.keys().next().value!)
      }
      const ttl = ok ? GATEWAY_CACHE_TTL_MS : GATEWAY_FAILURE_COOLDOWN_MS
      cache.set(distroKey, { gateway, verified: ok, expiresAt: now() + ttl })
    }
    return ok ? { mode: 'nat', gateway } : { mode: 'unverified' }
  })
  inFlight.set(distroKey, probePromise)
  return waitCaller(probePromise, options.timeoutMs, options.signal)
}
