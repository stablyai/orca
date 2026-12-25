import { runProcess } from '@orca/process-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

export type OsProcessIdentity = {
  startedAt: string
  pgid: number
  command: string
}

export type PersistedProcessHandleProbe = {
  pid: number
  pgid: number
  startedAt: string
  command: string
  hostId?: string
  wslDistro?: string | null
}

export function errnoCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
    ? err.code
    : undefined
}

export function isLocalNativeExecutionHost(hostId?: string, wslDistro?: string | null): boolean {
  if (hostId !== undefined && hostId !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (wslDistro !== undefined && wslDistro !== null) {
    return false
  }
  return true
}

export function isPidDead(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    // Only ESRCH proves the process is gone; EPERM means it is alive under another user/privilege.
    return errnoCode(err) === 'ESRCH'
  }
}

export function isProcessGroupDead(
  pgid: number,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform === 'win32' || !Number.isSafeInteger(pgid) || pgid <= 0) {
    return false
  }
  try {
    process.kill(-pgid, 0)
    return false
  } catch (err) {
    // POSIX: only ESRCH proves the process group is gone; EPERM means at least one member is alive.
    return errnoCode(err) === 'ESRCH'
  }
}

/** Parse one line of `LC_ALL=C ps -o pgid=,lstart=,command= -p <pid>`. */
export function parsePosixPsIdentity(output: string): OsProcessIdentity | null {
  const trimmed = output.trim()
  if (!trimmed) {
    return null
  }
  const line = trimmed.split('\n')[0]?.trim() ?? ''
  const match = line.match(
    /^(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/
  )
  if (!match) {
    return null
  }
  return {
    pgid: Number(match[1]),
    startedAt: match[2].trim(),
    command: match[3].trim()
  }
}

async function runPosixPs(pid: number): Promise<string | null> {
  const args = ['-o', 'pgid=,lstart=,command=', '-p', String(pid)]
  const env = { ...process.env, LC_ALL: 'C', LANG: 'C' }
  const candidates = ['ps', '/usr/bin/ps', '/bin/ps']
  for (const bin of candidates) {
    try {
      const result = await runProcess({
        program: bin,
        args,
        env,
        timeoutMs: 2_000,
        maxOutputBytes: 64 * 1024
      })
      if (result.code === 0 && !result.timedOut) {
        return result.stdout
      }
      return null
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') {
        continue
      }
      return null
    }
  }
  return null
}

/** Read real OS process start time, PGID and command line for anti-PID-reuse verification.
 * Uses PATH-resolved `ps` with `LC_ALL=C` on POSIX and native Windows process creation time on win32. */
export async function readOsProcessIdentity(
  pid: number,
  platform: NodeJS.Platform = process.platform
): Promise<OsProcessIdentity | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  if (platform === 'win32') {
    try {
      const creationTimeMs = await readProcessStartTimeMs(pid, 'win32')
      if (
        typeof creationTimeMs !== 'number' ||
        !Number.isSafeInteger(creationTimeMs) ||
        creationTimeMs <= 0
      ) {
        return null
      }
      const stamp = String(creationTimeMs)
      return { pgid: pid, startedAt: stamp, command: `win32:${stamp}` }
    } catch {
      return null
    }
  }
  const stdout = await runPosixPs(pid)
  return stdout ? parsePosixPsIdentity(stdout) : null
}

/** Cold-restart OS verification with anti-PID-reuse and remote/WSL guards:
 * fails closed if non-local host, if process group/PID is alive, or if PID identity cannot be proven recycled. */
export async function verifyPersistedProcessHandleDead(
  handle: PersistedProcessHandleProbe,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  if (!isLocalNativeExecutionHost(handle.hostId, handle.wslDistro)) {
    return false
  }
  if (platform === 'win32') {
    // Windows has no POSIX negative-pgid kill(-pgid, 0); never pass a negative PID to process.kill.
    if (isPidDead(handle.pid)) {
      return true
    }
    if (!handle.startedAt) {
      return false
    }
    const current = await readOsProcessIdentity(handle.pid, 'win32')
    return current ? current.startedAt !== handle.startedAt : isPidDead(handle.pid)
  }
  if (!isProcessGroupDead(handle.pgid, platform)) {
    return false
  }
  if (isPidDead(handle.pid)) {
    return true
  }
  if (!handle.startedAt || !handle.command) {
    return false
  }
  const current = await readOsProcessIdentity(handle.pid, platform)
  if (!current) {
    return isPidDead(handle.pid)
  }
  return (
    current.pgid !== handle.pgid &&
    current.startedAt !== handle.startedAt &&
    current.command !== handle.command
  )
}
