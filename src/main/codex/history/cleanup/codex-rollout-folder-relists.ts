import type { Dirent, Stats } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { createCodexRolloutFolderStamps } from './codex-rollout-folder-stamps'
import { resolveCodexSubdirRoots } from './codex-rollout-archive-snapshot'

const RELISTS_PER_SWEEP = 25
const UNFINISHED_HEADER_GRACE_MS = 10 * 60 * 1000

export type RolloutDirectoryEntry = Pick<Dirent, 'name' | 'isDirectory' | 'isFile'>

export async function readNewRolloutEntries(
  dir: string,
  names: readonly string[],
  seen: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<RolloutDirectoryEntry[] | null> {
  const entries: RolloutDirectoryEntry[] = []
  for (const name of names) {
    signal?.throwIfAborted()
    const id = codexPhysicalRolloutId(name)
    if (!id || seen.has(id)) {
      continue
    }
    try {
      if ((await lstat(join(dir, name))).isFile()) {
        entries.push({ name, isDirectory: () => false, isFile: () => true })
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        // A concurrent move or compression invalidated the names just read.
        return null
      }
      throw error
    }
  }
  return entries
}

/** Codex names new rollouts by local date. Keep the stable sweep's window around today. */
function recentRolloutDates(): string[][] {
  const now = Date.now()
  return [-3, -2, -1, 0, 1].map((offset) => {
    const day = new Date(now)
    day.setDate(day.getDate() + offset)
    return [
      String(day.getFullYear()),
      String(day.getMonth() + 1).padStart(2, '0'),
      String(day.getDate()).padStart(2, '0')
    ]
  })
}

export function recentRolloutFolders(root: string): Set<string> {
  return new Set(recentRolloutDates().map((parts) => join(root, ...parts)))
}

export async function isStaleUnfinishedRollout(path: string): Promise<boolean> {
  try {
    const entry = await lstat(path)
    return Date.now() - entry.mtimeMs >= UNFINISHED_HEADER_GRACE_MS
  } catch {
    return false
  }
}

/** An abandoned zero-byte rollout holds no fork link. A torn header may have lost one. */
export async function isStaleEmptyRollout(path: string): Promise<boolean> {
  try {
    const entry = await lstat(path)
    return (
      entry.isFile() && entry.size === 0 && Date.now() - entry.mtimeMs >= UNFINISHED_HEADER_GRACE_MS
    )
  } catch {
    return false
  }
}

async function readDirectory(path: string): Promise<Stats | null> {
  try {
    const entry = await lstat(path)
    return entry.isDirectory() ? entry : null
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

type RolloutFolder = { path: string; entry: Stats; archive: boolean }

async function readFolders(
  sessions: ReadonlySet<string>,
  archives: ReadonlySet<string>,
  dates: readonly string[][]
): Promise<RolloutFolder[]> {
  const probes = new Map<string, Promise<Stats | null>>()
  const read = (path: string) => {
    const probe = probes.get(path) ?? readDirectory(path)
    probes.set(path, probe)
    return probe
  }
  const folders = await Promise.all([
    ...[...sessions].flatMap((root) =>
      dates.map(async (parts) => {
        let path = root
        // Match the scan's refusal to follow links below a rollout root, including into WSL.
        for (const part of parts) {
          path = join(path, part)
          if (!(await read(path))) {
            return []
          }
        }
        const entry = await read(path)
        return entry ? [{ path, entry, archive: false }] : []
      })
    ),
    ...[...archives].map(async (path) => {
      const entry = await read(path)
      return entry ? [{ path, entry, archive: true }] : []
    })
  ])
  return folders.flat()
}

export function createCodexRolloutFolderRelists(signal?: AbortSignal) {
  const stamps = createCodexRolloutFolderStamps()
  let remaining = RELISTS_PER_SWEEP
  const archiveNamesRemaining = new Map<string, number>()
  const beforeWalk = async (path: string) => {
    const statAt = Date.now()
    const entry = await readDirectory(path)
    return () => {
      if (entry) {
        stamps.listed(path, entry, statAt)
      }
    }
  }

  return {
    beforeWalk: async (path: string, archive: boolean) => {
      const remember = await beforeWalk(path)
      return (names: number) => {
        remember()
        // Charge archive re-lists by names read so our own unlinks can shrink the work.
        if (archive) {
          archiveNamesRemaining.set(path, Math.max(1, names) * (RELISTS_PER_SWEEP + 1))
        }
      }
    },
    refresh: async (
      homes: readonly string[],
      scannedRoots: ReadonlyMap<string, boolean>,
      verifyOnly: boolean,
      visit: (path: string, archive: boolean, names: readonly string[]) => Promise<boolean>
    ): Promise<boolean> => {
      signal?.throwIfAborted()
      const options = {
        homes,
        onReadError: () => undefined,
        signal
      }
      const [sessions, archives] = await Promise.all([
        resolveCodexSubdirRoots({ ...options, subdir: 'sessions', resolvedRoots: new Map() }),
        resolveCodexSubdirRoots({
          ...options,
          subdir: 'archived_sessions',
          resolvedRoots: new Map()
        })
      ])
      if (
        !sessions.complete ||
        !archives.complete ||
        [...sessions.paths, ...archives.paths].some((path) => scannedRoots.get(path) !== true)
      ) {
        return false
      }
      const dates = recentRolloutDates()
      const currentFolders = () => readFolders(sessions.paths, archives.paths, dates)
      const changed = (folder: RolloutFolder) =>
        stamps.state(folder.path, folder.entry) !== 'current'
      const folders = (await currentFolders()).filter(changed)
      if (folders.length === 0) {
        return true
      }
      if (verifyOnly) {
        return false
      }
      // Each unlink in a watched folder also changes its stamp. Fail closed at the stable cap.
      if (
        folders.some(
          ({ path, archive }) => archive && (archiveNamesRemaining.get(path) ?? 0) <= 0
        ) ||
        folders.filter(({ archive }) => !archive).length > remaining
      ) {
        return false
      }
      const unsettledFor = () =>
        Math.max(...folders.map(({ entry }) => stamps.unsettledFor(entry.mtimeMs)))
      // Timers truncate fractional ms and can fire early against Date.now(): re-check until settled.
      for (let wait = unsettledFor(); wait > 0; wait = unsettledFor()) {
        await delay(wait, undefined, { signal })
      }
      for (const { path, archive } of folders) {
        signal?.throwIfAborted()
        const remember = await beforeWalk(path)
        const names = await readdir(path)
        if (archive) {
          const budget = (archiveNamesRemaining.get(path) ?? 0) - Math.max(1, names.length)
          archiveNamesRemaining.set(path, budget)
          if (budget < 0) {
            return false
          }
        } else {
          remaining -= 1
        }
        if (!(await visit(path, archive, names))) {
          return false
        }
        remember()
      }
      // A fork can appear in an earlier folder while later folders are being read.
      return !(await currentFolders()).some(changed)
    }
  }
}
