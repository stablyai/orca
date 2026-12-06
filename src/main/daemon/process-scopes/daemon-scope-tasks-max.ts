import { access, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { cgroupPathFromProcLine } from './daemon-user-manager-lifetime'
import {
  DAEMON_SCOPE_UNIT_PREFIX,
  scopeUnitFromCgroupPath,
  SYSTEMD_BOOT_PATH,
  SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS,
  SYSTEMD_TASKS_MAX_INFINITY,
  type DurableDaemonScopeCommand
} from './daemon-cgroup-scope'

const CANONICAL_USER_RUNTIME_DIR =
  typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null

export type AsyncScopeCommandRunner = (
  command: DurableDaemonScopeCommand,
  timeoutMs: number
) => Promise<Pick<ProcessResult, 'code' | 'timedOut'>>

type CgroupPidsTarget = { unit: string; pidsMaxPath: string }

/** Lists candidate (unit, pids.max) pairs across cgroup v2, hybrid, and v1 hierarchies. */
function resolveDaemonScopePidsTargets(contents: string, cgroupRoot: string): CgroupPidsTarget[] {
  let v2Path: string | null = null
  let v1PidsPath: string | null = null
  let v1SystemdPath: string | null = null
  for (const line of contents.split('\n')) {
    const fields = line.split(':')
    const path = cgroupPathFromProcLine(line)
    if (fields.length < 3 || !path) {
      continue
    }
    const controllers = fields[1]?.split(',') ?? []
    if (fields[0] === '0') {
      v2Path = path
    } else if (controllers.includes('pids')) {
      v1PidsPath = path
    } else if (controllers.includes('name=systemd')) {
      v1SystemdPath = path
    }
  }
  const rel = (path: string): string => path.replace(/^\/+/, '')
  const targets: CgroupPidsTarget[] = []
  if (v2Path) {
    const unit = scopeUnitFromCgroupPath(v2Path)
    if (unit?.startsWith(DAEMON_SCOPE_UNIT_PREFIX)) {
      targets.push({ unit, pidsMaxPath: join(cgroupRoot, rel(v2Path), 'pids.max') })
    }
  }
  if (v1PidsPath) {
    const unit =
      scopeUnitFromCgroupPath(v1PidsPath) ??
      (v1SystemdPath ? scopeUnitFromCgroupPath(v1SystemdPath) : null)
    if (unit?.startsWith(DAEMON_SCOPE_UNIT_PREFIX)) {
      targets.push({ unit, pidsMaxPath: join(cgroupRoot, 'pids', rel(v1PidsPath), 'pids.max') })
    }
  }
  return targets
}

/** Returns an adopted durable daemon scope whose cgroup still carries a finite pids.max cap. */
export async function readCappedDurableDaemonScopeUnit(
  pid: number,
  procRoot = '/proc',
  cgroupRoot = '/sys/fs/cgroup'
): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  let contents: string
  try {
    contents = await readFile(join(procRoot, String(pid), 'cgroup'), 'utf8')
  } catch {
    return null
  }
  // Try each hierarchy that can host pids.max (v2 first, then v1 pids controller on hybrid/v1 hosts).
  for (const target of resolveDaemonScopePidsTargets(contents, cgroupRoot)) {
    try {
      const pidsMax = (await readFile(target.pidsMaxPath, 'utf8')).trim()
      return pidsMax && pidsMax !== 'max' ? target.unit : null
    } catch {
      continue
    }
  }
  return null
}

async function hasReachableBusAsync(runtimeDir: string): Promise<boolean> {
  try {
    return (await stat(join(runtimeDir, 'bus'))).isSocket()
  } catch {
    return false
  }
}

async function resolveUserRuntimeDirAsync(
  env: NodeJS.ProcessEnv,
  canonicalDir: string | null
): Promise<string | null> {
  if (canonicalDir && (await hasReachableBusAsync(canonicalDir))) {
    return canonicalDir
  }
  if (env.XDG_RUNTIME_DIR && (await hasReachableBusAsync(env.XDG_RUNTIME_DIR))) {
    return env.XDG_RUNTIME_DIR
  }
  return null
}

export function buildDaemonScopeTasksMaxRelaxCommand(
  unit: string,
  env: NodeJS.ProcessEnv,
  runtimeDir: string | null = null
): DurableDaemonScopeCommand {
  const next: NodeJS.ProcessEnv = runtimeDir ? { ...env, XDG_RUNTIME_DIR: runtimeDir } : { ...env }
  // busctl prefers DBUS_SESSION_BUS_ADDRESS; service hardening may set it to disabled:.
  delete next.DBUS_SESSION_BUS_ADDRESS
  return {
    command: 'busctl',
    args: [
      '--user',
      'call',
      'org.freedesktop.systemd1',
      '/org/freedesktop/systemd1',
      'org.freedesktop.systemd1.Manager',
      'SetUnitProperties',
      'sba(sv)',
      unit,
      'true',
      '1',
      'TasksMax',
      't',
      SYSTEMD_TASKS_MAX_INFINITY
    ],
    env: next
  }
}

/** Lifts systemd's 15% DefaultTasksMax on an adopted daemon scope without blocking or restarting agents. */
export async function relaxAdoptedDaemonScopeTasksMax(
  pid: number,
  deps: {
    env?: NodeJS.ProcessEnv
    platform?: NodeJS.Platform
    canonicalRuntimeDir?: string | null
    systemdBootPath?: string
    /** Absolute deadline; preparation and busctl both stay within this budget. */
    deadlineMs?: number
    readCappedScope?: typeof readCappedDurableDaemonScopeUnit
    runRelax?: AsyncScopeCommandRunner
  } = {}
): Promise<boolean> {
  const {
    env = process.env,
    platform = process.platform,
    systemdBootPath = SYSTEMD_BOOT_PATH,
    deadlineMs = Date.now() + SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS,
    readCappedScope = readCappedDurableDaemonScopeUnit,
    runRelax = (command, budgetMs) =>
      runProcess({
        program: command.command,
        args: command.args,
        env: command.env,
        timeoutMs: budgetMs,
        stdio: 'ignore'
      })
  } = deps
  const remainingMs = (): number => Math.floor(deadlineMs - Date.now())
  const totalBudgetMs = remainingMs()
  if (platform !== 'linux' || totalBudgetMs <= 0) {
    return false
  }
  const canonicalDir =
    deps.canonicalRuntimeDir !== undefined ? deps.canonicalRuntimeDir : CANONICAL_USER_RUNTIME_DIR
  const prepared = await withTimeout(
    (async (): Promise<{ runtimeDir: string; unit: string } | null> => {
      const hasSystemd = await access(systemdBootPath).then(
        () => true,
        () => false
      )
      if (!hasSystemd) {
        return null
      }
      const runtimeDir = await resolveUserRuntimeDirAsync(env, canonicalDir)
      if (!runtimeDir) {
        return null
      }
      const unit = await readCappedScope(pid)
      return unit ? { runtimeDir, unit } : null
    })(),
    Math.min(SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS, totalBudgetMs),
    null
  )
  const budgetMs = remainingMs()
  if (!prepared || budgetMs <= 0) {
    return false
  }
  const execBudgetMs = Math.min(SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS, budgetMs)
  try {
    const result = await withTimeout(
      runRelax(
        buildDaemonScopeTasksMaxRelaxCommand(prepared.unit, env, prepared.runtimeDir),
        execBudgetMs
      ),
      execBudgetMs,
      { code: null, timedOut: true }
    )
    return result.code === 0 && !result.timedOut
  } catch {
    return false
  }
}

/** Keeps `pty-spawn-unhealthy` (and degraded PTY routing) unless the post-relax recheck succeeds. */
export async function recheckHealthAfterTasksMaxRelax<Health extends string>(
  initialHealth: Health,
  relax: () => Promise<boolean>,
  recheck: () => Promise<Health>,
  onRelaxed?: () => void
): Promise<Health> {
  if (initialHealth !== 'pty-spawn-unhealthy' || !(await relax())) {
    return initialHealth
  }
  onRelaxed?.()
  const rechecked = await recheck()
  return rechecked === 'healthy' ? rechecked : initialHealth
}
