// Reads which managed runtime releases a live process recorded itself in, for reclaim only.

import { readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { captureProcessTable } from '../../shared/process-observation/tables/process-table-ps-capture'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { readWindowsProcessIdentityTableFresh } from '../windows/windows-process-table'
import {
  linuxProcessStartTicks,
  processExists,
  RELEASE_USERS_DIRECTORY
} from './managed-runtime-release-users'

// Windows creation times are exact; macOS ps start times count whole seconds.
const START_TIME_SLACK_MS = process.platform === 'win32' ? 0 : 1_000

/** Wall-clock start times of `pids` in ms; a pid missing from the map has exited, and null means unknown. */
async function processStartTimes(pids: number[]): Promise<Map<number, number> | null> {
  const times = new Map<number, number>()
  if (process.platform === 'win32') {
    const wanted = new Set(pids)
    const rows = await readWindowsProcessIdentityTableFresh().catch(() => null)
    for (const row of rows ?? []) {
      if (wanted.has(row.pid)) {
        if (row.creationTimeMs === undefined) {
          return null
        }
        times.set(row.pid, row.creationTimeMs)
      }
    }
    return rows ? times : null
  }
  try {
    // macOS pins ps to an English locale, so lstart parses.
    const table = await captureProcessTable(['-o', 'pid=,lstart=', '-p', pids.join(',')])
    for (const line of table.split('\n').filter((row) => row.trim())) {
      const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
      const started = match ? Date.parse(match[2]) : Number.NaN
      if (!match || !Number.isFinite(started)) {
        // A row this can't read leaves identity unknown.
        return null
      }
      times.set(Number(match[1]), started)
    }
    return times
  } catch {
    return null
  }
}

/** Whether the process at a recorded pid is the one that recorded it; null when unknown. */
async function sameProcess(
  record: LiveRecord,
  started: Map<number, number> | null
): Promise<boolean | null> {
  if (process.platform === 'linux') {
    // Start ticks since boot, compared exactly; a record without them can't tell.
    const ticks = record.ticks ? await linuxProcessStartTicks(record.pid) : null
    return ticks === null ? null : ticks === record.ticks
  }
  if (started === null) {
    return null
  }
  const startedAt = started.get(record.pid)
  return (
    startedAt !== undefined &&
    (record.recordedAt === 0 || startedAt <= record.recordedAt + START_TIME_SLACK_MS)
  )
}

type LiveRecord = { users: string; pid: number; recordedAt: number; ticks?: string }
type ReleaseUsage = { records: LiveRecord[] } | 'unknown'

/** Records of processes that still exist; drops the rest. */
async function readUsage(folder: string): Promise<ReleaseUsage> {
  const users = join(folder, RELEASE_USERS_DIRECTORY)
  let names: string[]
  try {
    names = await readdir(users)
  } catch (error) {
    return isDefinitiveAbsence(error) ? { records: [] } : 'unknown'
  }
  const records: LiveRecord[] = []
  for (const name of names) {
    const pid = Number(name)
    if (Number.isSafeInteger(pid) && pid > 0 && processExists(pid)) {
      const [time, ticks] = (await readFile(join(users, name), 'utf8').catch(() => '')).split(' ')
      const recordedAt = Number(time)
      records.push({
        users,
        pid,
        recordedAt: Number.isFinite(recordedAt) ? recordedAt : 0,
        ...(ticks ? { ticks } : {})
      })
    } else {
      await unlink(join(users, name)).catch(() => undefined)
    }
  }
  return { records }
}

export type ReleaseUse = 'used' | 'unused'

/**
 * Whether a live process recorded itself in each folder, dropping records of exited processes.
 * `identity` also drops records whose pid now names another process, reading the process table at
 * most once for all folders (Linux reads each pid's own start ticks instead).
 */
export async function runtimeReleasesUse(
  folders: readonly string[],
  { identity }: { identity: boolean }
): Promise<ReleaseUse[]> {
  const usage = await Promise.all(folders.map(readUsage))
  const live = usage.flatMap((entry) => (entry === 'unknown' ? [] : entry.records))
  const started =
    identity && live.length > 0 && process.platform !== 'linux'
      ? await processStartTimes(live.map(({ pid }) => pid))
      : null
  return Promise.all(
    usage.map(async (entry): Promise<ReleaseUse> => {
      if (entry === 'unknown') {
        // Unreadable records keep the release; removing one in use loses the user's agent.
        return 'used'
      }
      if (entry.records.length === 0) {
        return 'unused'
      }
      if (!identity) {
        return 'used'
      }
      let used = false
      for (const record of entry.records) {
        if ((await sameProcess(record, started)) !== false) {
          used = true
        } else {
          await unlink(join(record.users, String(record.pid))).catch(() => undefined)
        }
      }
      return used ? 'used' : 'unused'
    })
  )
}

const RECORDING_SINCE = '.release-users-since'

/**
 * When a build that records release users first ran here, or null while processes from before
 * then may still run: those recorded nothing, until the machine restarts after that time.
 */
export async function unrecordedUsersSince(runtimesRoot: string): Promise<number | null> {
  const file = join(runtimesRoot, RECORDING_SINCE)
  const now = Date.now()
  let since: number
  try {
    since = Number(await readFile(file, 'utf8'))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      // Unreadable: keep what may be used, without moving the first-run time.
      return now
    }
    since = Number.NaN
  }
  // A marker from a clock that ran ahead would keep every later release; restart it from now.
  if (!Number.isFinite(since) || since <= 0 || since > now) {
    since = now
    await writeFile(file, String(since)).catch(() => undefined)
  }
  return now - uptime() * 1000 < since ? since : null
}
