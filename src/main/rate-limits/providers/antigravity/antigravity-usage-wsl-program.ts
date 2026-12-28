import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { PROXY_ENV_KEYS } from '#shared/network/network-proxy'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { buildWslCapturedLoginShellCommand } from '#shared/shell/wsl/wsl-login-shell-command'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  hasCompleteStdoutFence,
  parseWslGuestProxyFields,
  peekWslGuestEnvironment,
  updateWslGuestProxyEnv,
  WSL_GUEST_PROXY_PROBE_SCRIPT,
  type WslGuestEnvironment
} from '../../../wsl/execution/wsl-guest-environment'
import {
  envHasLoopbackHttpsProxyUrl,
  resolveWslHostProxyGateway,
  rewriteEnvLoopbackProxyUrls
} from '../../../wsl/networking/wsl-host-proxy-gateway'
import {
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES
} from './antigravity-usage-command'
import type { WslAntigravityRunner } from './antigravity-usage-credential-gate'
import { resolveAntigravityHostHome } from './antigravity-usage-host-program'
import {
  buildCasePreservingWslProxyScript,
  buildHostProxySeedEnv,
  emptyWslProbeResult,
  hasGoHttpsProxy,
  isRetryableProxyFailure,
  MIN_PROXY_FAILOVER_REMAINING_MS,
  resolveWslHostProxyAttempts,
  runWslUsageAttempts,
  sameEnvRecord,
  toWslAttemptEnv,
  type WslAttemptKind,
  type WslTaggedAttempt,
  type WslUsageProbeResult
} from './antigravity-usage-wsl-proxy-env'
import {
  resolveAntigravityAgentProxyEnv,
  type AntigravityUsageProxySettings
} from './antigravity-usage-proxy-env'

const GUEST_RECENT_MS = 5_000
const GUEST_PROBE_TIMEOUT_MS = 3_000
const GUEST_FAIL_COOLDOWN_MS = 60_000
const GUEST_PASSIVE_COOLDOWN_MS = 10 * 60_000
const ROUTE_HINT_TTL_MS = 30 * 60_000
const MAX_HINTS = 16
const DEFAULT_KEY = {}
type RouteHint = { fingerprint: string; kind: WslAttemptKind; expiresAt: number }
const routeHintsByRunner = new WeakMap<object, Map<string, RouteHint>>()
const guestProbeCooldownByRunner = new WeakMap<object, Map<string, number>>()

const getRunnerMap = <V>(store: WeakMap<object, Map<string, V>>, key: object) => {
  const map = store.get(key) ?? new Map<string, V>()
  store.set(key, map)
  return map
}

const setBounded = <V>(map: Map<string, V>, key: string, value: V) => {
  if (!map.has(key) && map.size >= MAX_HINTS) {
    map.delete(map.keys().next().value!)
  }
  map.set(key, value)
}

type WslProxyEnv = Readonly<Record<string, string>>
type WslAgentProxy = {
  env: Record<string, string>
  urlEnv: Record<string, string>
  merge: (guestEnv?: WslProxyEnv) => WslProxyEnv | undefined
  guestRoute: (guestEnv?: WslProxyEnv) => WslProxyEnv | undefined
}

function pickAgentProxyUrlEnv(agentProxyEnv: WslProxyEnv): Record<string, string> {
  const urls: Record<string, string> = {}
  for (const key of PROXY_ENV_KEYS) {
    const value = agentProxyEnv[key]
    if (value !== undefined) {
      urls[key] = value
    }
  }
  return urls
}

function createWslAgentProxy(
  settings: AntigravityUsageProxySettings | undefined,
  platform: NodeJS.Platform
): WslAgentProxy {
  const env = resolveAntigravityAgentProxyEnv(settings, platform)
  const hasEnv = Object.keys(env).length > 0
  const merge = (guestEnv?: WslProxyEnv): WslProxyEnv | undefined =>
    hasEnv ? { ...guestEnv, ...env } : guestEnv
  const loopbackProxy = envHasLoopbackHttpsProxyUrl(env)
  // A loopback proxy configured on the host needs the WSL host-gateway rewrite, so it takes the host route.
  const guestRoute = (guestEnv?: WslProxyEnv): WslProxyEnv | undefined =>
    loopbackProxy ? undefined : merge(guestEnv)
  return { env, urlEnv: pickAgentProxyUrlEnv(env), merge, guestRoute }
}

function overlayAgentProxyUrls(
  env: Readonly<Record<string, string | undefined>>,
  agentProxyUrlEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): Record<string, string> {
  const overlaid =
    Object.keys(agentProxyUrlEnv).length > 0
      ? overlayEnvironmentVariables(env, agentProxyUrlEnv, platform)
      : env
  return Object.fromEntries(
    Object.entries(overlaid).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

function buildWslHostProxySeed(
  rawHostEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  guestProxyEnv: WslProxyEnv | undefined,
  agentProxy: WslAgentProxy
): NodeJS.ProcessEnv {
  const hostEnv =
    Object.keys(agentProxy.env).length > 0
      ? overlayEnvironmentVariables(rawHostEnv, agentProxy.env, platform)
      : rawHostEnv
  return overlayAgentProxyUrls(
    buildHostProxySeedEnv(hostEnv, platform, guestProxyEnv),
    agentProxy.urlEnv,
    platform
  )
}

function toWslAttemptEnvWithAgentProxy(
  attemptEnv: NodeJS.ProcessEnv,
  guestProxyEnv: WslProxyEnv | undefined,
  agentProxy: WslAgentProxy,
  platform: NodeJS.Platform
): Record<string, string> {
  return overlayAgentProxyUrls(
    toWslAttemptEnv(attemptEnv, guestProxyEnv),
    agentProxy.urlEnv,
    platform
  )
}

export function prepareWslAntigravityRunner(options: {
  command: string
  distro: string
  runWsl: WslAntigravityRunner
  cacheKeyRunner?: object
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  networkProxySettings?: AntigravityUsageProxySettings
  refreshProxy?: boolean
  platform?: NodeJS.Platform
  signal?: AbortSignal
  now?: () => number
}) {
  const { command, distro, runWsl, signal } = options
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  const runnerKey = options.cacheKeyRunner ?? DEFAULT_KEY
  const distroKey = distro.trim().toLowerCase()
  const agentProxy = createWslAgentProxy(options.networkProxySettings, platform)

  const runWithEnv = (
    args: readonly string[],
    timeoutMs: number,
    env: Readonly<Record<string, string>>
  ) => {
    const carrier = buildCasePreservingWslProxyScript(env)
    const base = {
      distro,
      loginPath: 'preferred' as const,
      timeoutMs,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      signal
    }
    return carrier
      ? runWsl({
          ...base,
          shell: 'sh',
          script: carrier.script,
          args: [command, ...args],
          env: carrier.env
        })
      : runWsl({ ...base, program: command, args, env })
  }

  const probeGuestProxy = async (expected: WslGuestEnvironment, remainingMs: number) => {
    const cooldowns = getRunnerMap(guestProbeCooldownByRunner, runnerKey)
    if (!options.refreshProxy && (cooldowns.get(distroKey) ?? 0) > now()) {
      return null
    }
    const captured = buildWslCapturedLoginShellCommand(WSL_GUEST_PROXY_PROBE_SCRIPT)
    const probe = await runWsl({
      distro,
      loginPath: 'none',
      shell: 'sh',
      script: captured.command,
      timeoutMs: Math.min(GUEST_PROBE_TIMEOUT_MS, Math.max(1, remainingMs)),
      maxOutputBytes: 64 * 1024,
      signal
    })
    const parsed =
      !signal?.aborted &&
      !probe.timedOut &&
      probe.code === 0 &&
      !probe.outputTruncated &&
      hasCompleteStdoutFence(probe.stdout, captured.beginMarker, captured.endMarker)
        ? parseWslGuestProxyFields((captured.readStdout(probe.stdout) ?? '').split('\0'))
        : null
    if (parsed === null) {
      if (!signal?.aborted) {
        setBounded(cooldowns, distroKey, now() + GUEST_FAIL_COOLDOWN_MS)
      }
      return null
    }
    if (options.refreshProxy) {
      cooldowns.delete(distroKey)
    } else {
      setBounded(cooldowns, distroKey, now() + GUEST_PASSIVE_COOLDOWN_MS)
    }
    const proxyEnv = Object.keys(parsed).length > 0 ? parsed : undefined
    updateWslGuestProxyEnv(distro, expected, proxyEnv, now())
    return { proxyEnv }
  }

  const runUsage = async (
    args: readonly string[],
    timeoutMs: number
  ): Promise<WslUsageProbeResult> => {
    const deadline = now() + timeoutMs
    const cachedGuest = peekWslGuestEnvironment(distro)
    let guestProxyEnv = cachedGuest?.proxyEnv
    let guestRouteProxy = agentProxy.guestRoute(guestProxyEnv)
    const age = cachedGuest?.proxyProbedAt !== undefined ? now() - cachedGuest.proxyProbedAt : -1
    let guestRefreshed = age >= 0 && age < GUEST_RECENT_MS

    // Only explicit refresh probes the interactive login shell proactively; passive polls stay zero-overhead (#14288).
    if (options.refreshProxy && cachedGuest && !guestRefreshed) {
      const fresh = await probeGuestProxy(cachedGuest, deadline - now())
      if (signal?.aborted) {
        return emptyWslProbeResult()
      }
      if (fresh) {
        guestProxyEnv = fresh.proxyEnv
        guestRouteProxy = agentProxy.guestRoute(guestProxyEnv)
        guestRefreshed = true
      }
    }

    if (hasGoHttpsProxy(guestRouteProxy)) {
      const remaining = deadline - now()
      if (remaining <= 0) {
        return emptyWslProbeResult({ timedOut: true })
      }
      const firstGuestRouteProxy = guestRouteProxy
      const first = await runWithEnv(args, remaining, {
        ...guestRouteProxy,
        ...ANTIGRAVITY_PROBE_ENV
      })
      if (
        guestRefreshed ||
        !cachedGuest ||
        signal?.aborted ||
        !isRetryableProxyFailure(first) ||
        deadline - now() < MIN_PROXY_FAILOVER_REMAINING_MS
      ) {
        return first
      }
      const fresh = await probeGuestProxy(cachedGuest, deadline - now())
      if (signal?.aborted) {
        return emptyWslProbeResult()
      }
      if (!fresh || deadline - now() < MIN_PROXY_FAILOVER_REMAINING_MS) {
        return first
      }
      guestProxyEnv = fresh.proxyEnv
      guestRouteProxy = agentProxy.guestRoute(guestProxyEnv)
      if (hasGoHttpsProxy(guestRouteProxy)) {
        return sameEnvRecord(guestRouteProxy, firstGuestRouteProxy)
          ? first
          : runWithEnv(args, deadline - now(), { ...guestRouteProxy, ...ANTIGRAVITY_PROBE_ENV })
      }
    }

    const rawHostEnv = await (options.resolveEnvironment?.() ?? hostShellEnvironment(true))
    if (signal?.aborted) {
      return emptyWslProbeResult()
    }
    const guestProxyForBypass = agentProxy.merge(guestProxyEnv)
    const resolved = await resolveWslHostProxyAttempts(
      buildWslHostProxySeed(rawHostEnv, platform, guestProxyForBypass, agentProxy),
      { settings: options.networkProxySettings, platform, signal, remainingMs: deadline - now() }
    )
    if (!resolved.ok) {
      return resolved.result
    }
    const proxiedAttempts = resolved.attempts.filter(hasGoHttpsProxy)
    const allProxiedAreLoopback =
      proxiedAttempts.length > 0 && proxiedAttempts.every(envHasLoopbackHttpsProxyUrl)
    const gw = proxiedAttempts.some(envHasLoopbackHttpsProxyUrl)
      ? await resolveWslHostProxyGateway({
          distro,
          runWsl,
          cacheKeyRunner: options.cacheKeyRunner,
          wslConfigPath: join(resolveAntigravityHostHome(rawHostEnv, 'win32'), '.wslconfig'),
          refresh: options.refreshProxy,
          timeoutMs: deadline - now(),
          signal,
          now
        })
      : null
    if (signal?.aborted) {
      return emptyWslProbeResult()
    }
    const natGateway = gw?.mode === 'nat' ? gw.gateway : null

    const primary: WslTaggedAttempt[] = []
    const loopback: WslTaggedAttempt[] = []
    const direct: WslTaggedAttempt[] = []
    for (const attempt of resolved.attempts) {
      const normalized = toWslAttemptEnvWithAgentProxy(
        attempt,
        guestProxyForBypass,
        agentProxy,
        platform
      )
      if (!hasGoHttpsProxy(attempt)) {
        direct.push({ kind: 'direct', env: normalized })
      } else {
        const isLoopback = envHasLoopbackHttpsProxyUrl(attempt)
        const rewritten =
          isLoopback && natGateway ? rewriteEnvLoopbackProxyUrls(normalized, natGateway) : null
        if (rewritten) {
          primary.push({ kind: 'rewritten', env: rewritten })
          loopback.push({ kind: 'loopback', env: normalized })
        } else {
          primary.push({ kind: isLoopback ? 'loopback' : 'proxy', env: normalized })
        }
      }
    }
    // Preserve pre-fix direct reachability only when every proxied route is a Windows loopback proxy across NAT.
    if (!direct.length && allProxiedAreLoopback && gw?.mode !== 'mirrored') {
      direct.push({
        kind: 'direct',
        env: toWslAttemptEnvWithAgentProxy({}, guestProxyForBypass, agentProxy, platform)
      })
    }

    const ordered = [...primary, ...loopback, ...direct]
    const useRouteHint = allProxiedAreLoopback && ordered.length > 1
    const raw = `${gw?.mode ?? 'none'}:${natGateway?.host ?? ''}|${resolved.attempts.map((a) => `${a.HTTPS_PROXY ?? ''}|${a.https_proxy ?? ''}`).join(';')}`
    const fp = createHash('sha256').update(raw).digest('hex')
    const hints = getRunnerMap(routeHintsByRunner, runnerKey)
    const preferred = useRouteHint && !options.refreshProxy ? hints.get(distroKey) : undefined
    const hintedKind =
      preferred && preferred.fingerprint === fp && now() < preferred.expiresAt
        ? preferred.kind
        : undefined
    if (hintedKind) {
      ordered.sort((a, b) => Number(b.kind === hintedKind) - Number(a.kind === hintedKind))
      if (ordered[0]?.kind === hintedKind) {
        ordered[0] = { ...ordered[0], hinted: true }
      }
    }

    return runWslUsageAttempts({
      attempts: ordered,
      deadline,
      now,
      signal,
      onHintFailed: useRouteHint ? () => hints.delete(distroKey) : undefined,
      onSuccess: useRouteHint
        ? (kind) => {
            const expiresAt = hintedKind === kind ? preferred!.expiresAt : now() + ROUTE_HINT_TTL_MS
            setBounded(hints, distroKey, { fingerprint: fp, kind, expiresAt })
          }
        : undefined,
      runAttempt: (attemptEnv, remainingMs) => runWithEnv(args, remainingMs, attemptEnv)
    })
  }

  return {
    runVersion: (args: readonly string[], timeoutMs: number) =>
      runWithEnv(args, timeoutMs, ANTIGRAVITY_PROBE_ENV),
    runUsage
  }
}
