// Reads which managed runtime releases a live process recorded itself in, for reclaim only.

import { randomUUID } from 'node:crypto'
import { readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { loadWindowsNativeRegistry } from '../windows/windows-native-registry'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  processExists,
  processStartIdentity,
  RELEASE_USERS_DIRECTORY,
  STAGED_RECORD
} from './managed-runtime-release-users'

// A terminal records itself in every agent's release, and each runtime's cleanup checks it, so one
// read per pid serves them all for a minute. A stale answer only ever keeps a release: an exited
// pid is dropped before this is asked, and a reused one reads as its recorder.
const IDENTITY_REUSE_MS = 60_000
let identities = new Map<string, Promise<string | null>>()
let identitiesSince = 0

function currentIdentity(record: LiveRecord): Promise<string | null> {
  if (Date.now() - identitiesSince > IDENTITY_REUSE_MS) {
    identities = new Map()
    identitiesSince = Date.now()
  }
  // Keyed on the recorded identity too, so a pid reused within the minute is read afresh.
  const key = `${record.pid}:${record.identity}`
  let read = identities.get(key)
  if (!read) {
    read = processStartIdentity(record.pid, record.identity)
    identities.set(key, read)
  }
  return read
}

/** Whether the process at a recorded pid is the one that recorded it; null when unknown. */
async function sameProcess(record: LiveRecord): Promise<boolean | null> {
  if (!record.identity) {
    return null
  }
  // An unreadable or malformed identity proves nothing either way.
  const current = await currentIdentity(record)
  if (current === null) {
    return processExists(record.pid) ? null : false
  }
  return current === record.identity
}

type LiveRecord = { users: string; pid: number; identity: string }
type ReleaseUsage = { records: LiveRecord[] } | 'unknown'

/** Records of processes that still exist, with their identity only when `identity`; drops the rest. */
async function readUsage(folder: string, identity: boolean): Promise<ReleaseUsage> {
  const users = join(folder, RELEASE_USERS_DIRECTORY)
  let names: string[]
  try {
    names = await readdir(users)
  } catch (error) {
    return isDefinitiveAbsence(error) ? { records: [] } : 'unknown'
  }
  const records: LiveRecord[] = []
  for (const name of names) {
    if (name.startsWith(STAGED_RECORD)) {
      // A record another process (the terminal daemon) is still writing: its user is unknown yet,
      // so the release stays. A writer that died left it behind.
      const writer = Number(name.slice(STAGED_RECORD.length).split('-')[0])
      if (Number.isSafeInteger(writer) && writer > 0 && processExists(writer)) {
        return 'unknown'
      }
      await unlink(join(users, name)).catch(() => undefined)
      continue
    }
    const pid = Number(name)
    if (Number.isSafeInteger(pid) && pid > 0 && processExists(pid)) {
      const recorded = identity
        ? (await readFile(join(users, name), 'utf8').catch(() => '')).trim()
        : ''
      records.push({ users, pid, identity: recorded })
    } else {
      await unlink(join(users, name)).catch(() => undefined)
    }
  }
  return { records }
}

export type ReleaseUse = 'used' | 'unused'

/**
 * Whether a live process recorded itself in each folder, dropping records of exited processes.
 * `identity` also drops records whose pid now names another process, reading each recorded pid's
 * creation time.
 */
export async function runtimeReleasesUse(
  folders: readonly string[],
  { identity }: { identity: boolean }
): Promise<ReleaseUse[]> {
  const usage = await Promise.all(folders.map((folder) => readUsage(folder, identity)))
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
        if ((await sameProcess(record)) !== false) {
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
  const id = await (bootId ??= readBootId())
  const uptimeMs = uptime() * 1000
  return { id, startedAt: Date.now() - uptimeMs, uptimeMs }
}

let bootId: Promise<string | null> | undefined

/** A per-boot id the clock can't move: Linux boot_id, macOS boot session UUID, Windows boot count. */
async function readBootId(): Promise<string | null> {
  if (process.platform === 'linux') {
    return (
      (await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim() || null
    )
  }
  if (process.platform === 'win32') {
    return windowsBootCount()
  }
  if (process.platform !== 'darwin') {
    return null
  }
  const result = await runProcess({
    program: '/usr/sbin/sysctl',
    args: ['-n', 'kern.bootsessionuuid'],
    timeoutMs: 5_000,
    maxOutputBytes: 1024
  }).catch(() => null)
  return (result?.code === 0 && result.stdout.trim()) || null
}

function windowsBootCount(): string | null {
  try {
    const registry = loadWindowsNativeRegistry()
    const key = registry.getRegistryKey(registry.HK.LM, WINDOWS_BOOT_COUNT_KEY)
    const count = key?.BootId?.value
    return typeof count === 'number' && Number.isSafeInteger(count) ? `boot-count:${count}` : null
  } catch {
    return null
  }
}

// Windows counts boots here (the prefetcher's BootId), readable without elevation.
const WINDOWS_BOOT_COUNT_KEY =
  'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters'

function restartedSince(baseline: Boot, now: Boot): boolean {
  if (baseline.id && now.id) {
    return baseline.id !== now.id
  }
  // Without a boot id only uptime, which no clock change moves: it falls only across a restart.
  // A restart that went unseen keeps the listed releases longer, never shorter.
  return now.uptimeMs < baseline.uptimeMs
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
