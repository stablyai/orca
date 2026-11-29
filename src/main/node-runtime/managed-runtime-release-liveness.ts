// Reads which managed runtime releases a live process recorded itself in, for reclaim only.

import { readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { captureProcessTable } from '../../shared/process-observation/tables/process-table-ps-capture'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { readWindowsProcessIdentityTableFresh } from '../windows/windows-process-table'
import { RELEASE_USERS_DIRECTORY } from './managed-runtime-release-users'

// Windows creation times are exact wall-clock times. ps elapsed time counts whole seconds, and on
// Linux a wall-clock step after the record shifts the estimate, so err well toward keeping.
const START_TIME_SLACK_MS = process.platform === 'win32' ? 0 : 10 * 60_000

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

/** `[[dd-]hh:]mm:ss` as ps prints elapsed time, in every locale. */
function elapsedSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text)
  if (!match) {
    return null
  }
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds
}

/** Start times of `pids` in ms; a pid missing from the map has exited, and null means unknown. */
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
    const table = await captureProcessTable(['-o', 'pid=,etime=', '-p', pids.join(',')])
    const now = Date.now()
    for (const line of table.split('\n').filter((row) => row.trim())) {
      const [pid, elapsed] = line.trim().split(/\s+/)
      const seconds = elapsed ? elapsedSeconds(elapsed) : null
      if (seconds === null) {
        // A row this can't read leaves identity unknown.
        return null
      }
      times.set(Number(pid), now - seconds * 1000)
    }
    return times
  } catch {
    return null
  }
}

type LiveRecord = { users: string; pid: number; recordedAt: number }
type ReleaseUsage = { records: LiveRecord[]; recorded: boolean } | 'unknown'

/** Records of processes that still exist; drops the rest. */
async function readUsage(folder: string): Promise<ReleaseUsage> {
  const users = join(folder, RELEASE_USERS_DIRECTORY)
  let names: string[]
  try {
    names = await readdir(users)
  } catch (error) {
    return isDefinitiveAbsence(error) ? { records: [], recorded: false } : 'unknown'
  }
  const records: LiveRecord[] = []
  for (const name of names) {
    const pid = Number(name)
    if (Number.isSafeInteger(pid) && pid > 0 && processExists(pid)) {
      const recordedAt = Number(await readFile(join(users, name), 'utf8').catch(() => ''))
      records.push({ users, pid, recordedAt: Number.isFinite(recordedAt) ? recordedAt : 0 })
    } else {
      await unlink(join(users, name)).catch(() => undefined)
    }
  }
  return { records, recorded: true }
}

/** `never-recorded`: nothing launched by a build that records has used it, so its users are unknown. */
export type ReleaseUse = 'used' | 'unused' | 'never-recorded'

/**
 * Whether a live process recorded itself in each folder, dropping records of exited processes.
 * `identity` also drops records whose pid now names a process started after the record, reading
 * the process table once for all folders.
 */
export async function runtimeReleasesUse(
  folders: readonly string[],
  { identity }: { identity: boolean }
): Promise<ReleaseUse[]> {
  const usage = await Promise.all(folders.map(readUsage))
  const live = usage.flatMap((entry) => (entry === 'unknown' ? [] : entry.records))
  const started =
    identity && live.length > 0 ? await processStartTimes(live.map(({ pid }) => pid)) : null
  return Promise.all(
    usage.map(async (entry): Promise<ReleaseUse> => {
      if (entry === 'unknown') {
        // Unreadable records keep the release; removing one in use loses the user's agent.
        return 'used'
      }
      if (!entry.recorded) {
        return 'never-recorded'
      }
      if (entry.records.length === 0) {
        return 'unused'
      }
      if (!identity || started === null) {
        return 'used'
      }
      let used = false
      for (const { users, pid, recordedAt } of entry.records) {
        const startedAt = started.get(pid)
        if (
          startedAt !== undefined &&
          (recordedAt === 0 || startedAt <= recordedAt + START_TIME_SLACK_MS)
        ) {
          used = true
        } else {
          await unlink(join(users, String(pid))).catch(() => undefined)
        }
      }
      return used ? 'used' : 'unused'
    })
  )
}
