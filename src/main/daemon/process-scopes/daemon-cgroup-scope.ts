// Detached process groups still inherit service cgroups; a separate user scope survives service shutdown.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import { cgroupPathFromProcLine, userManagerOutlivesCaller } from './daemon-user-manager-lifetime'

const SYSTEMD_RUN_BINARY = 'systemd-run'
export const DAEMON_SCOPE_UNIT_PREFIX = 'orca-daemon-'
export const SYSTEMD_BOOT_PATH = '/run/systemd/system'
const SYSTEMD_RUN_PROBE_TIMEOUT_MS = 2_000
export const SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS = 5_000
const LEGACY_SCOPE_PREFIX = 'app-orca-'
/** Systemd D-Bus UINT64_MAX encoding for `TasksMax=infinity`. */
export const SYSTEMD_TASKS_MAX_INFINITY = '18446744073709551615'

// Resolve the per-UID runtime directory independently of service-hardened environment overrides.
const CANONICAL_USER_RUNTIME_DIR =
  typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null

// Restrict unit names even when the caller supplies a non-UUID nonce.
export function daemonScopeUnitName(launchNonce: string): string {
  return `${DAEMON_SCOPE_UNIT_PREFIX}${launchNonce.replace(/[^A-Za-z0-9:_.-]/g, '-')}.scope`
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
function resolveUserRuntimeDir(env: NodeJS.ProcessEnv, canonicalDir: string | null): string | null {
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
  timeoutMs: number,
  signal?: AbortSignal
) => Promise<Pick<ProcessResult, 'code' | 'timedOut'>> | Pick<ProcessResult, 'code' | 'timedOut'>

export type SystemdScopeMigrationRunner = (
  command: DurableDaemonScopeCommand,
  timeoutMs: number
) => Promise<Pick<ProcessResult, 'code' | 'timedOut'>> | Pick<ProcessResult, 'code' | 'timedOut'>

const runSystemdRunVersionProbe: SystemdRunVersionProbe = (program, timeoutMs, signal) =>
  runProcess({ program, args: ['--version'], stdio: 'ignore', timeoutMs, signal })

export type ScopeProbeDeps = {
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  canonicalRuntimeDir?: string | null
  systemdBootPath?: string
  runVersionProbe?: SystemdRunVersionProbe
  outlivesCaller?: () => Promise<boolean> | boolean
}

// Explicit null disables the canonical directory; undefined uses the host default.
function resolveCanonicalRuntimeDir(deps: ScopeProbeDeps): string | null {
  return deps.canonicalRuntimeDir !== undefined
    ? deps.canonicalRuntimeDir
    : CANONICAL_USER_RUNTIME_DIR
}

export async function isDurableDaemonScopeSupported(deps: ScopeProbeDeps = {}): Promise<boolean> {
  const {
    env = process.env,
    platform = process.platform,
    systemdBootPath = SYSTEMD_BOOT_PATH,
    signal
  } = deps
  const runVersionProbe = deps.runVersionProbe ?? runSystemdRunVersionProbe
  const outlivesCaller = deps.outlivesCaller ?? (() => userManagerOutlivesCaller({ signal }))
  const canonicalRuntimeDir = resolveCanonicalRuntimeDir(deps)
  if (
    platform !== 'linux' ||
    !existsSync(systemdBootPath) ||
    !resolveUserRuntimeDir(env, canonicalRuntimeDir)
  ) {
    return false
  }
  signal?.throwIfAborted()
  if (!(await outlivesCaller())) {
    // A live user bus alone does not prove the manager survives logout.
    return false
  }
  signal?.throwIfAborted()
  try {
    const probe = await runVersionProbe(SYSTEMD_RUN_BINARY, SYSTEMD_RUN_PROBE_TIMEOUT_MS, signal)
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

export function isDaemonScopeUnit(unit: string): boolean {
  return (
    (unit.startsWith(DAEMON_SCOPE_UNIT_PREFIX) && unit.endsWith('.scope')) ||
    isLegacyDaemonScopeUnit(unit)
  )
}

export function isLegacyDaemonScopeUnit(unit: string | null): boolean {
  return unit?.startsWith(LEGACY_SCOPE_PREFIX) === true && unit.endsWith('.scope')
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

export type LegacyDaemonScopeProcesses = {
  unit: string
  pids: number[]
}

export function readLegacyDaemonScopeProcesses(
  pid: number,
  procRoot = '/proc',
  cgroupRoot = '/sys/fs/cgroup'
): LegacyDaemonScopeProcesses | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  try {
    const cgroup = readFileSync(join(procRoot, String(pid), 'cgroup'), 'utf8')
    const path = cgroupPathFromProc(cgroup)
    const unit = path ? scopeUnitFromCgroupPath(path) : null
    if (unit === null || !isLegacyDaemonScopeUnit(unit) || !path) {
      return null
    }
    const pids = readFileSync(join(cgroupRoot, path.replace(/^\/+/, ''), 'cgroup.procs'), 'utf8')
      .split(/\s+/)
      .map((token) => Number(token))
      .filter((value) => Number.isSafeInteger(value) && value > 0)
    return pids.length > 0 ? { unit, pids } : null
  } catch {
    return null
  }
}

export function buildLegacyScopeMigrationCommand(
  launchNonce: string,
  pids: readonly number[],
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null = CANONICAL_USER_RUNTIME_DIR
): DurableDaemonScopeCommand {
  const runtimeDir = resolveUserRuntimeDir(env, canonicalRuntimeDir)
  const migrationEnv: NodeJS.ProcessEnv = runtimeDir
    ? { ...env, XDG_RUNTIME_DIR: runtimeDir }
    : { ...env }
  // busctl prefers DBUS_SESSION_BUS_ADDRESS; service hardening may set it to disabled:.
  delete migrationEnv.DBUS_SESSION_BUS_ADDRESS
  return {
    command: 'busctl',
    args: [
      '--user',
      'call',
      'org.freedesktop.systemd1',
      '/org/freedesktop/systemd1',
      'org.freedesktop.systemd1.Manager',
      'StartTransientUnit',
      'ssa(sv)a(sa(sv))',
      daemonScopeUnitName(launchNonce),
      'fail',
      '2',
      'PIDs',
      'au',
      String(pids.length),
      ...pids.map(String),
      'TasksMax',
      't',
      SYSTEMD_TASKS_MAX_INFINITY,
      '0'
    ],
    env: migrationEnv
  }
}

export async function migrateLegacyDaemonScope(
  pid: number,
  launchNonce: string,
  deps: ScopeProbeDeps & {
    procRoot?: string
    cgroupRoot?: string
    runMigration?: SystemdScopeMigrationRunner
  } = {}
): Promise<boolean> {
  const {
    env = process.env,
    procRoot = '/proc',
    runMigration = (command, timeoutMs) =>
      runProcess({
        program: command.command,
        args: command.args,
        env: command.env,
        timeoutMs,
        stdio: 'ignore'
      })
  } = deps
  if ((deps.platform ?? process.platform) !== 'linux' || !Number.isSafeInteger(pid) || pid <= 0) {
    return false
  }
  try {
    const cgroup = await readFile(join(procRoot, String(pid), 'cgroup'), 'utf8')
    const unit = scopeUnitFromCgroupPath(cgroupPathFromProc(cgroup) ?? '')
    if (!isLegacyDaemonScopeUnit(unit) || !(await isDurableDaemonScopeSupported(deps))) {
      return false
    }
    // Confirm membership after the probes before migrating any PIDs.
    const legacy = readLegacyDaemonScopeProcesses(pid, procRoot, deps.cgroupRoot)
    if (!legacy || legacy.unit !== unit || !legacy.pids.includes(pid)) {
      return false
    }
    const canonicalDir = resolveCanonicalRuntimeDir(deps)
    const result = await runMigration(
      buildLegacyScopeMigrationCommand(launchNonce, legacy.pids, env, canonicalDir),
      SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS
    )
    return result.code === 0 && !result.timedOut
  } catch {
    return false
  }
}

/** Place the daemon or terminal host in a sibling user scope so unit-scoped parent shutdown cannot kill it. */
export function buildDurableDaemonScopeCommand(
  execPath: string,
  scriptArgs: string[],
  unitOrNonce: string,
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null = CANONICAL_USER_RUNTIME_DIR
): DurableDaemonScopeCommand {
  const unit = unitOrNonce.endsWith('.scope') ? unitOrNonce : daemonScopeUnitName(unitOrNonce)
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
      `--unit=${unit}`,
      '--property=TimeoutStopSec=5s',
      // Remove systemd's 15% DefaultTasksMax on the multi-agent daemon scope; parent slice limits still apply.
      '--property=TasksMax=infinity',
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
    if (last && (last.startsWith(DAEMON_SCOPE_UNIT_PREFIX) || isLegacyDaemonScopeUnit(last))) {
      return last
    }
  }
  return null
}
