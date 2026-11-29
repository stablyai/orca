// Detached process groups still inherit service cgroups; a separate user scope survives service shutdown.
// Keep launch probes synchronous so readiness listeners attach in the spawn tick.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import { cgroupPathFromProcLine, userManagerOutlivesCaller } from './daemon-user-manager-lifetime'

const SYSTEMD_RUN_BINARY = 'systemd-run'
// Kairo-owned namespace: an independently installed Orca also names its scopes `orca-daemon-*`.
const UNIT_NAME_PREFIX = 'kairo-daemon-'
const HISTORICAL_DAEMON_SCOPE_PREFIX = 'orca-daemon-'
const SYSTEMD_BOOT_PATH = '/run/systemd/system'
const SYSTEMD_RUN_PROBE_TIMEOUT_MS = 2_000
// Upstream Orca named its app-owned scopes this way before the per-daemon scope migration.
const LEGACY_SCOPE_PREFIX = 'app-orca-'

// Resolve the per-UID runtime directory independently of service-hardened environment overrides.
export const CANONICAL_USER_RUNTIME_DIR =
  typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null

// Restrict unit names even when the caller supplies a non-UUID nonce.
export function daemonScopeUnitName(launchNonce: string): string {
  return `${UNIT_NAME_PREFIX}${launchNonce.replace(/[^A-Za-z0-9:_.-]/g, '-')}.scope`
}

// A leftover file or directory is not a user bus; check for a socket without connecting.
function hasReachableBus(runtimeDir: string): boolean {
  try {
    return statSync(join(runtimeDir, 'bus')).isSocket()
  } catch {
    return false
  }
}

// Prefer the real per-UID bus: service hardening may redirect XDG_RUNTIME_DIR to private scratch.
export function resolveUserRuntimeDir(
  env: NodeJS.ProcessEnv,
  canonicalDir: string | null
): string | null {
  if (canonicalDir && hasReachableBus(canonicalDir)) {
    return canonicalDir
  }
  if (env.XDG_RUNTIME_DIR && hasReachableBus(env.XDG_RUNTIME_DIR)) {
    return env.XDG_RUNTIME_DIR
  }
  return null
}

type SystemdRunVersionProbe = (
  binary: string,
  timeoutMs: number
) => Pick<ProcessResult, 'code' | 'timedOut'>

function runSystemdRunVersionProbe(
  binary: string,
  timeoutMs: number
): Pick<ProcessResult, 'code' | 'timedOut'> {
  return runProcessSync({ program: binary, args: ['--version'], stdio: 'ignore', timeoutMs })
}

export type ScopeProbeDeps = {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  canonicalRuntimeDir?: string | null
  systemdBootPath?: string
  runVersionProbe?: SystemdRunVersionProbe
  outlivesCaller?: () => boolean
}

// Explicit null disables the canonical directory; undefined uses the host default.
export function resolveCanonicalRuntimeDir(deps: ScopeProbeDeps): string | null {
  return deps.canonicalRuntimeDir !== undefined
    ? deps.canonicalRuntimeDir
    : CANONICAL_USER_RUNTIME_DIR
}

export function isDurableDaemonScopeSupported(deps: ScopeProbeDeps = {}): boolean {
  const {
    env = process.env,
    platform = process.platform,
    systemdBootPath = SYSTEMD_BOOT_PATH,
    runVersionProbe = runSystemdRunVersionProbe,
    outlivesCaller = userManagerOutlivesCaller
  } = deps
  const canonicalRuntimeDir = resolveCanonicalRuntimeDir(deps)
  if (platform !== 'linux') {
    return false
  }
  if (!existsSync(systemdBootPath)) {
    return false
  }
  if (!resolveUserRuntimeDir(env, canonicalRuntimeDir)) {
    return false
  }
  if (!outlivesCaller()) {
    // A live user bus alone does not prove the manager survives logout.
    return false
  }
  try {
    const probe = runVersionProbe(SYSTEMD_RUN_BINARY, SYSTEMD_RUN_PROBE_TIMEOUT_MS)
    // Timeouts and non-zero exits cannot establish usable scope support.
    return probe.code === 0 && !probe.timedOut
  } catch {
    return false
  }
}

export function userManagerEnv(
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null = CANONICAL_USER_RUNTIME_DIR
): NodeJS.ProcessEnv {
  const runtimeDir = resolveUserRuntimeDir(env, canonicalRuntimeDir)
  const next: NodeJS.ProcessEnv = runtimeDir ? { ...env, XDG_RUNTIME_DIR: runtimeDir } : { ...env }
  removeChromiumDisabledSessionBus(next)
  return next
}

export type DurableDaemonScopeCommand = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

export function isLegacyDaemonScopeUnit(unit: string | null): boolean {
  // `orca-daemon-*` is deliberately excluded: another Orca owns that name on the same user bus.
  return unit?.startsWith(LEGACY_SCOPE_PREFIX) === true && unit.endsWith('.scope')
}

/** Scopes a Kairo daemon may legitimately report from, including names older Kairo builds used. */
export function isDaemonScopeUnit(unit: string | null): boolean {
  return (
    unit?.startsWith(UNIT_NAME_PREFIX) === true ||
    unit?.startsWith(HISTORICAL_DAEMON_SCOPE_PREFIX) === true ||
    isLegacyDaemonScopeUnit(unit)
  )
}

export function cgroupPathFromProc(contents: string): string | null {
  const paths: { path: string; priority: number }[] = []
  for (const line of contents.split('\n')) {
    const fields = line.split(':')
    const path = cgroupPathFromProcLine(line)
    if (fields.length >= 3 && path) {
      const controllers = fields[1]?.split(',') ?? []
      const priority = fields[0] === '0' ? 0 : controllers.includes('name=systemd') ? 1 : 2
      paths.push({ path, priority })
    }
  }
  return paths.sort((left, right) => left.priority - right.priority)[0]?.path ?? null
}

export function scopeUnitFromCgroupPath(path: string): string | null {
  const unit = path.split('/').at(-1)?.trim()
  return unit?.endsWith('.scope') ? unit : null
}

/** Place the daemon in a sibling user scope so unit-scoped parent shutdown cannot kill it. */
export function buildDurableDaemonScopeCommand(
  execPath: string,
  scriptArgs: string[],
  launchNonce: string,
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null = CANONICAL_USER_RUNTIME_DIR
): DurableDaemonScopeCommand {
  const runtimeDir = resolveUserRuntimeDir(env, canonicalRuntimeDir)
  const scopeEnv: NodeJS.ProcessEnv = runtimeDir
    ? { ...env, XDG_RUNTIME_DIR: runtimeDir }
    : { ...env }
  // sd-bus prefers this over XDG_RUNTIME_DIR and refuses Chromium's marker (#25580).
  removeChromiumDisabledSessionBus(scopeEnv)
  return {
    command: SYSTEMD_RUN_BINARY,
    args: [
      '--user',
      '--scope',
      `--unit=${daemonScopeUnitName(launchNonce)}`,
      '--property=TimeoutStopSec=5s',
      '--collect',
      '--quiet',
      '--',
      execPath,
      ...scriptArgs
    ],
    env: scopeEnv
  }
}

/** Verify a newly launched daemon's scope; migrated legacy scopes may also contain the GUI. */
export function ownFreshDaemonScope(
  freshScope: boolean,
  launchNonce: string | undefined,
  detectScope: () => string | null = detectOwnCgroupScopeUnit
): string | null {
  if (!freshScope || !launchNonce) {
    return null
  }
  const unit = daemonScopeUnitName(launchNonce)
  return detectScope() === unit ? unit : null
}

/** Read actual cgroup membership so fallback or adopted daemons cannot claim unproven isolation. */
export function detectOwnCgroupScopeUnit(
  platform: NodeJS.Platform = process.platform,
  cgroupPath = '/proc/self/cgroup'
): string | null {
  if (platform !== 'linux') {
    return null
  }
  let contents: string
  try {
    contents = readFileSync(cgroupPath, 'utf8')
  } catch {
    return null
  }
  for (const line of contents.split('\n')) {
    // Handle both v2 unified and v1 systemd-controller paths.
    const last = line.split('/').at(-1)?.trim()
    if (last && isDaemonScopeUnit(last)) {
      return last
    }
  }
  return null
}
