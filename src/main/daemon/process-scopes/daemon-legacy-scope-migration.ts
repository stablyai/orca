import { join } from 'node:path'
import { readdir, readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import {
  cgroupPathFromProc,
  daemonScopeUnitName,
  isDurableDaemonScopeSupported,
  isLegacyDaemonScopeUnit,
  resolveCanonicalRuntimeDir,
  resolveUserRuntimeDir,
  scopeUnitFromCgroupPath,
  type DurableDaemonScopeCommand,
  type ScopeProbeDeps
} from './daemon-cgroup-scope'

const SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS = 5_000

type SystemdScopeMigrationRunner = (
  command: DurableDaemonScopeCommand,
  timeoutMs: number
) => Promise<Pick<ProcessResult, 'code' | 'timedOut'>>

export type LegacyDaemonScopeProcesses = {
  unit: string
  pids: number[]
}

/** The verified daemon and its descendants, never unrelated processes sharing its old scope. */
export async function readDaemonProcessTreePids(
  pid: number,
  procRoot = '/proc'
): Promise<number[]> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return []
  }
  const childrenByParent = new Map<number, number[]>()
  try {
    for (const entry of await readdir(procRoot)) {
      if (!/^\d+$/.test(entry)) {
        continue
      }
      const childPid = Number(entry)
      try {
        const stat = await readFile(join(procRoot, entry, 'stat'), 'utf8')
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
        const parentPid = Number(fields[1])
        if (!Number.isSafeInteger(parentPid) || parentPid <= 0) {
          continue
        }
        const children = childrenByParent.get(parentPid)
        if (children) {
          children.push(childPid)
        } else {
          childrenByParent.set(parentPid, [childPid])
        }
      } catch {
        // A process that exits while scanning cannot be migrated.
      }
    }
  } catch {
    return [pid]
  }
  const tree: number[] = []
  const queue = [pid]
  const seen = new Set<number>()
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined || seen.has(current)) {
      continue
    }
    seen.add(current)
    tree.push(current)
    queue.push(...(childrenByParent.get(current) ?? []))
  }
  return tree
}

export async function readLegacyDaemonScopeProcesses(
  pid: number,
  procRoot = '/proc',
  cgroupRoot = '/sys/fs/cgroup'
): Promise<LegacyDaemonScopeProcesses | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  try {
    const cgroup = await readFile(join(procRoot, String(pid), 'cgroup'), 'utf8')
    const path = cgroupPathFromProc(cgroup)
    const unit = path ? scopeUnitFromCgroupPath(path) : null
    if (unit === null || !isLegacyDaemonScopeUnit(unit) || !path) {
      return null
    }
    const legacyUnit = unit
    const scopePids = (
      await readFile(join(cgroupRoot, path.replace(/^\/+/, ''), 'cgroup.procs'), 'utf8')
    )
      .split(/\s+/)
      .map(Number)
      .filter((value) => Number.isSafeInteger(value) && value > 0)
    // Positive ownership: only the verified daemon's process tree moves out of the scope it shares
    // with the launching app, so an adopted GUI or another product's process is never claimed.
    const owned = new Set(await readDaemonProcessTreePids(pid, procRoot))
    const pids = scopePids.filter((scopePid) => owned.has(scopePid))
    return pids.includes(pid) ? { unit: legacyUnit, pids } : null
  } catch {
    return null
  }
}

export function buildLegacyScopeMigrationCommand(
  launchNonce: string,
  pids: readonly number[],
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null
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
      '1',
      'PIDs',
      'au',
      String(pids.length),
      ...pids.map(String),
      '0'
    ],
    env: migrationEnv
  }
}

/**
 * Move a daemon out of an upstream Orca app scope. Callers must pass a PID already verified as
 * this profile's daemon (command line, socket and token); a name match alone proves nothing.
 */
export async function migrateVerifiedLegacyDaemonScope(
  pid: number,
  launchNonce: string,
  deps: ScopeProbeDeps & {
    readProcesses?: typeof readLegacyDaemonScopeProcesses
    runMigration?: SystemdScopeMigrationRunner
  } = {}
): Promise<boolean> {
  const {
    env = process.env,
    platform = process.platform,
    readProcesses = readLegacyDaemonScopeProcesses,
    runMigration = (command, timeoutMs) =>
      runProcess({
        program: command.command,
        args: command.args,
        env: command.env,
        timeoutMs,
        stdio: 'ignore'
      })
  } = deps
  if (platform !== 'linux') {
    return false
  }
  // Cheap async evidence first: the launch-path scope probes below block main, and most adoptions
  // find an already-migrated daemon.
  const legacy = await readProcesses(pid)
  if (!legacy || !isDurableDaemonScopeSupported(deps)) {
    return false
  }
  try {
    const result = await runMigration(
      buildLegacyScopeMigrationCommand(
        launchNonce,
        legacy.pids,
        env,
        resolveCanonicalRuntimeDir(deps)
      ),
      SYSTEMD_SCOPE_MIGRATION_TIMEOUT_MS
    )
    return result.code === 0 && !result.timedOut
  } catch {
    return false
  }
}
