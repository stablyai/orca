import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { hasErrorCode } from '../endpoint/identity/daemon-process-inspection'
import { currentSystemBootId, readSystemBootId } from '../../system/system-boot'
import { getDaemonPidPath } from './daemon-spawner'

/** An older-protocol daemon's pid file names a process that still exists (it may be alive). */
export function legacyDaemonProcessMayBeAlive(
  runtimeDir: string,
  protocolVersion: number,
  currentBootId: string | null = currentSystemBootId()
): boolean {
  let content: string
  try {
    content = readFileSync(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
  } catch (error) {
    // EPERM on the pid file itself means unreadable, never another user's PID.
    return hasErrorCode(error, 'EPERM')
  }
  const parsed = parseDaemonPidFile(content)
  if (!parsed || startedInAnotherBoot(parsed, currentBootId)) {
    return false
  }
  try {
    process.kill(parsed.pid, 0)
    return true
  } catch (error) {
    // Only on Windows may EPERM still stand for this user's daemon.
    return hasErrorCode(error, 'EPERM') && !ownedByAnotherUser(error)
  }
}

/**
 * The strict, non-blocking form, for callers that read false as "no daemon here": exit proof, and
 * discovery deciding whether a record may be deleted. Only a missing pid file (ENOENT), a whole record
 * stamped with another boot's id, or a whole record's positive pid naming no process (ESRCH) or, on
 * POSIX, another user's process (EPERM) proves the daemon gone; an unreadable or torn record, or one
 * naming no positive pid, may still stand for a live daemon.
 */
export async function legacyDaemonMayStillRun(
  runtimeDir: string,
  protocolVersion: number
): Promise<boolean> {
  let content: string
  try {
    content = await readFile(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
  } catch (error) {
    // Keep filesystem permission errors conservative; only ENOENT proves the record is gone.
    return !hasErrorCode(error, 'ENOENT')
  }
  // Only a whole record proves which process it names: a torn one's integer prefix (of `12.5`, `12e3`,
  // or a cut-off pid) may name another process, whose ESRCH says nothing about this daemon. Nor does
  // signal 0 to zero or a negative pid, which probes a process group.
  const trimmed = content.trim()
  const record = trimmed.startsWith('{') ? parseDaemonPidFile(trimmed) : null
  if (record?.bootId && startedInAnotherBoot(record, await readSystemBootId())) {
    return false
  }
  // A bare record proves a pid only as plain digits; `1e3`, `0x10` or a zero-padded token is not one.
  const pid = trimmed.startsWith('{')
    ? (record?.pid ?? null)
    : /^[1-9]\d*$/.test(trimmed)
      ? Number(trimmed)
      : null
  if (pid === null || !Number.isSafeInteger(pid) || pid <= 0) {
    return true
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(hasErrorCode(error, 'ESRCH') || ownedByAnotherUser(error))
  }
}

// Departs from "EPERM means alive": on POSIX it names another user's process, never this user's daemon.
function ownedByAnotherUser(error: unknown): boolean {
  return process.platform !== 'win32' && hasErrorCode(error, 'EPERM')
}

/** After a reboot the pid may name another process; a record without a boot id keeps probing. */
function startedInAnotherBoot(record: { bootId: string | null }, current: string | null): boolean {
  return Boolean(record.bootId && current && record.bootId !== current)
}
