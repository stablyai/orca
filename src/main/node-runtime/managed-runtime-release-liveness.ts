// Reads which managed runtime releases a live process recorded itself in, for reclaim only.

import { randomUUID } from 'node:crypto'
import { readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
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

// Releases present when a build that records users first ran here, and the boot it ran in.
const RECORDING_BASELINE = '.release-users-baseline.json'

type Boot = { id: string | null; startedAt: number; uptimeMs: number }
type Baseline = { boot: Boot; releases: string[] }

async function currentBoot(): Promise<Boot> {
  const id =
    process.platform === 'linux'
      ? (await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim() || null
      : null
  const uptimeMs = uptime() * 1000
  return { id, startedAt: Date.now() - uptimeMs, uptimeMs }
}

function restartedSince(baseline: Boot, now: Boot): boolean {
  if (baseline.id && now.id) {
    return baseline.id !== now.id
  }
  // Without a boot id: a boot after the baseline started at least its uptime later.
  return now.uptimeMs < baseline.uptimeMs || now.startedAt - baseline.startedAt >= baseline.uptimeMs
}

/** `runtime/release` names on disk; null when a folder can't be listed. */
async function listReleases(runtimesRoot: string): Promise<string[] | null> {
  const list = (path: string) =>
    readdir(path).then(
      (names) => names.filter((name) => !name.startsWith('.')),
      (error: unknown) => (isDefinitiveAbsence(error) ? [] : null)
    )
  const runtimes = await list(runtimesRoot)
  if (runtimes === null) {
    return null
  }
  const releases = await Promise.all(
    runtimes.map(async (runtime) =>
      (await list(join(runtimesRoot, runtime)))?.map((name) => `${runtime}/${name}`)
    )
  )
  return releases.every((names) => names !== undefined) ? releases.flat() : null
}

function parseBaseline(text: string): Baseline | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || !('boot' in value) || !('releases' in value)) {
    return null
  }
  const { boot, releases } = value
  if (typeof boot !== 'object' || boot === null || !Array.isArray(releases)) {
    return null
  }
  const id = 'id' in boot && typeof boot.id === 'string' ? boot.id : null
  const startedAt = 'startedAt' in boot ? Number(boot.startedAt) : Number.NaN
  const uptimeMs = 'uptimeMs' in boot ? Number(boot.uptimeMs) : Number.NaN
  if (!Number.isFinite(startedAt) || !Number.isFinite(uptimeMs)) {
    return null
  }
  return {
    boot: { id, startedAt, uptimeMs },
    releases: releases.filter((release): release is string => typeof release === 'string')
  }
}

/**
 * Whether `runtime/release` existed before Orca recorded release users and the machine hasn't
 * restarted since: processes an older Orca started recorded nothing, so they may still run it.
 */
export async function preRecordingRelease(
  runtimesRoot: string
): Promise<(release: string) => boolean> {
  const file = join(runtimesRoot, RECORDING_BASELINE)
  const now = await currentBoot()
  const text = await readFile(file, 'utf8').catch(() => null)
  let baseline = text === null ? null : parseBaseline(text)
  if (!baseline) {
    // Missing, unreadable, or left corrupt by a failed write: what is on disk now still holds
    // every older build's release, so listing it again only keeps more, until the next restart.
    const releases = await listReleases(runtimesRoot)
    if (!releases) {
      return () => true
    }
    baseline = { boot: now, releases }
    // Written whole beside it, then renamed, so a full disk or crash leaves no partial file.
    const staged = `${file}.${process.pid}.${randomUUID()}`
    await writeFile(staged, JSON.stringify(baseline))
      .then(() => rename(staged, file))
      .catch(() => unlink(staged).catch(() => undefined))
  }
  if (restartedSince(baseline.boot, now)) {
    return () => false
  }
  const releases = new Set(baseline.releases)
  return (release) => releases.has(release)
}
