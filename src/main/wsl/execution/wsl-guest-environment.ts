import {
  recordWslDistroMayHaveStopped,
  wslDistroMayHaveStoppedAt,
  wslDistroStopSeenAt
} from '../discovery/wsl-distro-stop-window'
import {
  activeWslDefaultUserActDistro,
  isWslUserActRevokedFor,
  noteActiveWslUserActLaunched,
  revokeActiveWslUserAct,
  UNRESOLVED_WSL_DEFAULT_ACT_DISTRO
} from '../discovery/wsl-user-act-scope'
import { isWslHostFailureExitCode } from './wsl-process-failure'
import { runProcess } from '@orca/process-host'
import { PROXY_ENVIRONMENT_KEYS } from '../../../shared/network/network-proxy'
import {
  buildWslCapturedLoginShellCommand,
  buildWslExecArgs
} from '../../../shared/shell/wsl/wsl-login-shell-command'

/** Cache the distro login environment to retain user PATH without repeated blocking profile/login-shell probes (#14288/#9768). */

const MAX_GUEST_PROXY_VALUE_LENGTH = 4_096
const GUEST_PROXY_PRINTF_FORMAT = PROXY_ENVIRONMENT_KEYS.map(() => '%s').join('\\0')
const GUEST_PROXY_PRINTF_ARGS = PROXY_ENVIRONMENT_KEYS.map((key) => `"\${${key}:-}"`).join(' ')

export const WSL_GUEST_PROXY_PROBE_SCRIPT = `printf '${GUEST_PROXY_PRINTF_FORMAT}' ${GUEST_PROXY_PRINTF_ARGS}`

export type WslGuestEnvironment = {
  /** Login-shell PATH, as the user's own terminal would see it. */
  path: string
  home: string
  /** Absolute path to `env`, used to run programs without a shell. */
  envBinary: string
  proxyEnv?: Readonly<Record<string, string>>
  proxyProbedAt?: number
}

const PROBE_TIMEOUT_MS = 10_000
const PROBE_MAX_OUTPUT_BYTES = 64 * 1024
/** Keep transient cooldown short enough for a useful Try Again, but long enough to collapse cold-distro probe bursts. */
const TRANSIENT_RETRY_MS = 5_000
/** Explicit no-usable-env verdicts also expire: upgrades can temporarily remove env and must not disable WSL until restart. */
const REJECTED_RETRY_MS = 10 * 60_000

type ProbeOutcome =
  | { kind: 'resolved'; environment: WslGuestEnvironment }
  | { kind: 'rejected' }
  | { kind: 'transient'; hostStoppedAt?: number }

type SharedProbeResult = {
  environment: WslGuestEnvironment | null
  hostStoppedAt?: number
  notified?: Set<string>
}

const inFlight = new Map<string, Promise<SharedProbeResult>>()
const resolved = new Map<string, WslGuestEnvironment>()
const retryAfter = new Map<string, number>()
// A later caller with materially more budget deserves a retry after a starved probe.
const probedWithBudget = new Map<string, number>()

export const hasCompleteStdoutFence = (stdout: string, begin: string, end: string): boolean => {
  const index = stdout.lastIndexOf(begin)
  return index !== -1 && stdout.includes(end, index + begin.length)
}

// Parse atomically so proxy URLs never apply without their accompanying bypass rules.
export function parseWslGuestProxyFields(
  fields: readonly string[]
): Readonly<Record<string, string>> | null {
  if (fields.length !== PROXY_ENVIRONMENT_KEYS.length) {
    return null
  }
  const result: Record<string, string> = {}
  for (const [index, key] of PROXY_ENVIRONMENT_KEYS.entries()) {
    const raw = fields[index] ?? ''
    if (raw.length > MAX_GUEST_PROXY_VALUE_LENGTH || /[\n\r]/.test(raw)) {
      return null
    }
    if (raw.trim()) {
      result[key] = raw.trim()
    }
  }
  return result
}

/** A payload that is not three absolute, single-line POSIX values is a failed probe. */
function parseProbePayload(
  payload: string | null,
  complete: boolean,
  probedAt: number
): WslGuestEnvironment | null {
  if (payload === null) {
    return null
  }
  const [path = '', home = '', envBinary = '', ...proxyValues] = payload.split('\0')
  const isCleanAbsolute = (value: string): boolean =>
    value.startsWith('/') && !value.includes('\n') && !value.includes('\r')
  if (!path.includes('/') || path.length > 32_768 || /[\n\r]/.test(path)) {
    return null
  }
  if (!isCleanAbsolute(home) || !isCleanAbsolute(envBinary)) {
    return null
  }
  const proxyEnv = complete ? parseWslGuestProxyFields(proxyValues) : null
  return proxyEnv === null
    ? { path, home, envBinary }
    : {
        path,
        home,
        envBinary,
        ...(Object.keys(proxyEnv).length ? { proxyEnv } : {}),
        proxyProbedAt: probedAt
      }
}

const diedSilentlyAt = new Map<string, number>()

function applyProbeHostStopped(
  distro: string | undefined,
  observedAt: number,
  notified?: Set<string>
): void {
  const effective = distro?.trim() || activeWslDefaultUserActDistro()
  if (!effective) {
    return
  }
  revokeActiveWslUserAct(effective)
  if (effective !== UNRESOLVED_WSL_DEFAULT_ACT_DISTRO) {
    const key = cacheKey(effective)
    if (!notified?.has(key)) {
      notified?.add(key)
      const windowAt = performance.now()
      recordWslDistroMayHaveStopped(effective, { notify: true, observedAt, windowAt })
    }
  }
}

async function probeGuestEnvironment(
  distro: string | undefined,
  budgetMs: number,
  launch: WslProbeLaunch
): Promise<ProbeOutcome> {
  // Resolve env instead of assuming /usr/bin/env so relocated installs remain usable.
  const script = [
    '_orca_env=$(command -v env 2>/dev/null || true)',
    'case "$_orca_env" in /*) [ -x "$_orca_env" ] || exit 127 ;; *) exit 127 ;; esac',
    `printf '%s\\0%s\\0%s\\0${GUEST_PROXY_PRINTF_FORMAT}' "$PATH" "$HOME" "$_orca_env" ${GUEST_PROXY_PRINTF_ARGS}`
  ].join('\n')
  const captured = buildWslCapturedLoginShellCommand(script)
  const probeStartedAt = performance.now()
  const result = await runProcess({
    program: launch.program,
    args: buildWslExecArgs(distro, ['sh', '-c', captured.command]),
    // This path spawns wsl.exe directly; request UTF-8 or its UTF-16 errors corrupt the NUL-delimited payload (#9010).
    env: { ...process.env, WSL_UTF8: '1' },
    cwd: launch.cwd,
    timeoutMs: Math.min(PROBE_TIMEOUT_MS, budgetMs),
    maxOutputBytes: PROBE_MAX_OUTPUT_BYTES,
    // Root-only kill leaves wsl.exe's Windows-side children (conhost) behind on a wedged distro.
    terminationBarrier: true
  })
  if (result.timedOut) {
    return { kind: 'transient' }
  }
  const namedDistro = distro?.trim()
  const effectiveDistro = namedDistro || activeWslDefaultUserActDistro()
  if (result.code !== 0) {
    if (isWslHostFailureExitCode(result.code) || result.code === null) {
      return { kind: 'transient', hostStoppedAt: probeStartedAt }
    }
    if (
      namedDistro &&
      result.code !== 127 &&
      !result.stderr.trim() &&
      wslDistroStopSeenAt(namedDistro) >= (diedSilentlyAt.get(cacheKey(namedDistro)) ?? -Infinity)
    ) {
      // A killed probe says nothing; the caller's next running check must see past a stopping distro.
      // Once until a probe works or a list saw the distro stop: a profile that always fails silently is no stop.
      diedSilentlyAt.set(cacheKey(namedDistro), performance.now())
      recordWslDistroMayHaveStopped(namedDistro)
    }
    // Only explicit no-usable-env exit 127 gets the longer rejected cooldown; other failures are transient.
    return result.code === 127 ? { kind: 'rejected' } : { kind: 'transient' }
  }
  if (effectiveDistro === UNRESOLVED_WSL_DEFAULT_ACT_DISTRO) {
    if (!isWslUserActRevokedFor(undefined)) {
      noteActiveWslUserActLaunched(effectiveDistro)
    }
  } else if (effectiveDistro && wslDistroMayHaveStoppedAt(effectiveDistro) < probeStartedAt) {
    noteActiveWslUserActLaunched(effectiveDistro)
  }
  const complete =
    !result.outputTruncated &&
    hasCompleteStdoutFence(result.stdout, captured.beginMarker, captured.endMarker)
  const environment = parseProbePayload(captured.readStdout(result.stdout), complete, Date.now())
  if (environment && effectiveDistro && effectiveDistro !== UNRESOLVED_WSL_DEFAULT_ACT_DISTRO) {
    diedSilentlyAt.delete(cacheKey(effectiveDistro))
  }
  // Malformed output often means truncated/chatty rc lost the fence; retry transiently instead of applying the longer exit-127 cooldown.
  return environment ? { kind: 'resolved', environment } : { kind: 'transient' }
}

function cacheKey(distro: string | undefined): string {
  return distro?.trim().toLowerCase() ?? ''
}

/** Resolved by the caller, so a probe starts wsl.exe in the same tick as the caller's running check. */
type WslProbeLaunch = { program: string; cwd: string | undefined }

/** Null means "could not ask", never "has no PATH" -- callers fall back. */
export function getWslGuestEnvironment(
  distro: string | undefined,
  /** Respect the caller's remaining budget or probing may consume all time reserved for its actual command. */
  budgetMs: number,
  launch: WslProbeLaunch
): Promise<WslGuestEnvironment | null> {
  const key = cacheKey(distro)
  const cached = resolved.get(key)
  if (cached) {
    return Promise.resolve(cached)
  }
  const retry = retryAfter.get(key)
  if (retry !== undefined && Date.now() >= retry) {
    inFlight.delete(key)
    retryAfter.delete(key)
    probedWithBudget.delete(key)
  }
  // Retry failed probes with >1.5x budget: meaningful headroom without reprobes for every caller.
  const failedBudget = probedWithBudget.get(key)
  if (failedBudget !== undefined && budgetMs > failedBudget * 1.5) {
    inFlight.delete(key)
    retryAfter.delete(key)
    probedWithBudget.delete(key)
  }

  // Dropping in-flight failures must not bypass cooldown and recreate the spawn burst.
  const cooldown = retryAfter.get(key)
  if (cooldown !== undefined && Date.now() < cooldown && !inFlight.has(key)) {
    return Promise.resolve(resolved.get(key) ?? null)
  }

  const finalize = (result: SharedProbeResult): WslGuestEnvironment | null => {
    if (result.hostStoppedAt !== undefined) {
      applyProbeHostStopped(distro, result.hostStoppedAt, result.notified)
    }
    return result.environment
  }

  const existing = inFlight.get(key)
  if (existing) {
    // Join only within this caller's budget, not the starter's deadline.
    let timer: ReturnType<typeof setTimeout>
    return Promise.race([
      existing,
      new Promise<SharedProbeResult>((resolve) => {
        timer = setTimeout(() => resolve({ environment: null }), budgetMs)
        timer.unref?.()
      })
    ])
      .then(finalize)
      .finally(() => clearTimeout(timer))
  }
  // Publish before awaiting to collapse bursts; convert spawn rejection to transient or the cached rejection wedges WSL until restart.
  const probe: Promise<SharedProbeResult> = probeGuestEnvironment(distro, budgetMs, launch)
    .catch((): ProbeOutcome => ({ kind: 'transient' }))
    .then((outcome) => {
      const hostStoppedAt = outcome.kind === 'transient' ? outcome.hostStoppedAt : undefined
      const notified = hostStoppedAt !== undefined ? new Set<string>() : undefined
      if (inFlight.get(key) !== probe) {
        return {
          environment: outcome.kind === 'resolved' ? outcome.environment : null,
          hostStoppedAt,
          notified
        }
      }
      if (outcome.kind === 'resolved') {
        resolved.set(key, outcome.environment)
        diedSilentlyAt.delete(key)
        retryAfter.delete(key)
        probedWithBudget.delete(key)
        return { environment: outcome.environment }
      }
      retryAfter.set(
        key,
        Date.now() + (outcome.kind === 'transient' ? TRANSIENT_RETRY_MS : REJECTED_RETRY_MS)
      )
      probedWithBudget.set(key, budgetMs)
      return { environment: null, hostStoppedAt, notified }
    })
    .finally(() => {
      if (inFlight.get(key) === probe) {
        inFlight.delete(key)
      }
    })
  inFlight.set(key, probe)
  return probe.then(finalize)
}

/** Needed so a tool installed inside a running distro appears without a restart. */
export function invalidateWslGuestEnvironment(distro?: string, all = false): void {
  // Undefined means default distro; a separate all flag avoids evicting every distro on default Refresh.
  if (all) {
    inFlight.clear()
    resolved.clear()
    retryAfter.clear()
    probedWithBudget.clear()
    return
  }
  const key = cacheKey(distro)
  inFlight.delete(key)
  resolved.delete(key)
  retryAfter.delete(key)
  probedWithBudget.delete(key)
}

/** Cached guest login environment without probing. */
export function peekWslGuestEnvironment(
  distro: string | undefined
): WslGuestEnvironment | undefined {
  return resolved.get(cacheKey(distro))
}

export function updateWslGuestProxyEnv(
  distro: string | undefined,
  expected: WslGuestEnvironment,
  proxyEnv: Readonly<Record<string, string>> | undefined,
  probedAt: number
): void {
  const key = cacheKey(distro)
  if (resolved.get(key) !== expected) {
    return
  }
  const { path, home, envBinary } = expected
  resolved.set(key, {
    path,
    home,
    envBinary,
    ...(proxyEnv && Object.keys(proxyEnv).length ? { proxyEnv } : {}),
    proxyProbedAt: probedAt
  })
}
