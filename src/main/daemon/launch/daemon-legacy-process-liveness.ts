import { readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { DEADLINE_PASSED, monotonicNow } from '../../../shared/concurrency/deadline-settle-notifier'
import { loadLibprocAddon } from '../../../shared/process-observation/darwin/libproc-addon'
import {
  isNativeReaderHealthy,
  readFreshNativeTable,
  registerNativeRequest
} from '../../../shared/process-observation/darwin/libproc-native-reads'
import { readPsStdoutBudgeted } from '../../../shared/process-observation/darwin/libproc-process-table'
import { psLocaleEnvironment } from '../../../shared/process-observation/tables/ps-locale-environment'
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
    // EPERM proves nothing without a separate owner check; only ESRCH proves it gone.
    return hasErrorCode(error, 'EPERM')
  }
}

/**
 * The strict, non-blocking form, for callers that read false as "no daemon here": exit proof, and
 * discovery deciding whether a record may be deleted. Only a missing pid file (ENOENT), a whole record
 * stamped with another boot's id, or a whole record's positive pid naming no process (ESRCH) or, on
 * POSIX, a process positively verified to belong to another OS user proves the daemon gone; an
 * unreadable or torn record, raw EPERM without UID proof, or a non-positive pid stays conservative.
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
  return daemonMayStillRunFromPidRecord(content)
}

export async function daemonMayStillRunFromPidRecord(content: string): Promise<boolean> {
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
    if (hasErrorCode(error, 'ESRCH')) {
      return false
    }
    if (hasErrorCode(error, 'EPERM')) {
      return !(await isPidProvenForeignUser(pid))
    }
    return true
  }
}

/**
 * Positive proof that `pid` belongs to another OS user on POSIX, so it cannot be this user's daemon.
 * Never infers foreign ownership from EPERM alone: a same-uid or unreadable owner lookup stays false.
 */
async function isPidProvenForeignUser(pid: number): Promise<boolean> {
  const selfUid = process.getuid?.()
  if (selfUid === undefined) {
    return false
  }
  if (process.platform === 'linux') {
    try {
      const info = await stat(`/proc/${pid}`)
      return info.uid !== selfUid
    } catch {
      // hidepid=2 returns ENOENT for inaccessible live processes too; stay conservative.
      return false
    }
  }
  if (process.platform === 'darwin') {
    const addon = loadLibprocAddon()
    if (addon && isNativeReaderHealthy()) {
      try {
        const rows = await readFreshNativeTable(
          addon,
          { command: false, pids: [pid] },
          registerNativeRequest(),
          monotonicNow() + FOREIGN_UID_LOOKUP_TIMEOUT_MS
        )
        if (
          rows === 'helper-stalled' ||
          (rows === DEADLINE_PASSED && addon.isOutOfProcessHelper && !addon.isTableWarmingUp?.())
        ) {
          return false
        }
        const row = Array.isArray(rows) ? rows.find((entry) => entry.pid === pid) : undefined
        if (typeof row?.uid === 'number' && Number.isSafeInteger(row.uid)) {
          return row.uid !== selfUid
        }
      } catch {
        // Fall through to the budgeted /bin/ps lookup.
      }
    }
    if (addon?.isTableStalled?.()) {
      return false
    }
    const stdout = await readPsStdoutBudgeted(['-p', String(pid), '-o', 'uid='], {
      env: psLocaleEnvironment() ?? process.env,
      timeoutMs: FOREIGN_UID_LOOKUP_TIMEOUT_MS,
      maxOutputBytes: 256
    }).catch(() => null)
    if (stdout === null) {
      return false
    }
    const trimmed = stdout.trim()
    if (!/^\d+$/.test(trimmed)) {
      return false
    }
    const ownerUid = Number(trimmed)
    return Number.isSafeInteger(ownerUid) && ownerUid !== selfUid
  }
  return false
}

const FOREIGN_UID_LOOKUP_TIMEOUT_MS = 2_500

/** After a reboot the pid may name another process; a record without a boot id keeps probing. */
function startedInAnotherBoot(record: { bootId: string | null }, current: string | null): boolean {
  return Boolean(record.bootId && current && record.bootId !== current)
}
