import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { createCodexRolloutFolderStamps } from './codex-rollout-folder-stamps'
import { resolveCodexSubdirRoots } from './codex-rollout-archive-snapshot'

const RELISTS_PER_SWEEP = 25
const UNFINISHED_HEADER_GRACE_MS = 10 * 60 * 1000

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

async function readFolders(roots: ReadonlySet<string>, dates: readonly string[][]) {
  const probes = new Map<string, Promise<Stats | null>>()
  const read = (path: string) => {
    const probe = probes.get(path) ?? readDirectory(path)
    probes.set(path, probe)
    return probe
  }
  return (
    await Promise.all(
      [...roots].flatMap((root) =>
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
          return entry ? [{ path, entry }] : []
        })
      )
    )
  ).flat()
}

export function createCodexRolloutFolderRelists(signal?: AbortSignal) {
  const stamps = createCodexRolloutFolderStamps()
  let remaining = RELISTS_PER_SWEEP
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
    beforeWalk,
    refresh: async (
      homes: readonly string[],
      scannedRoots: ReadonlyMap<string, boolean>,
      list: (path: string) => Promise<boolean>
    ): Promise<boolean> => {
      signal?.throwIfAborted()
      const { complete, paths } = await resolveCodexSubdirRoots({
        homes,
        subdir: 'sessions',
        resolvedRoots: new Map(),
        onReadError: () => undefined,
        signal
      })
      if (!complete || [...paths].some((path) => scannedRoots.get(path) !== true)) {
        return false
      }
      const dates = recentRolloutDates()
      const changed = (folder: { path: string; entry: Stats }) =>
        stamps.state(folder.path, folder.entry) !== 'current'
      const folders = (await readFolders(paths, dates)).filter(changed)
      if (folders.length === 0) {
        return true
      }
      // Each unlink in a watched folder also changes its stamp. Fail closed at the stable cap.
      if (folders.length > remaining) {
        return false
      }
      const wait = Math.max(...folders.map(({ entry }) => stamps.unsettledFor(entry.mtimeMs)))
      if (wait > 0) {
        await delay(wait, undefined, { signal })
      }
      for (const { path } of folders) {
        signal?.throwIfAborted()
        remaining -= 1
        const remember = await beforeWalk(path)
        if (!(await list(path))) {
          return false
        }
        remember()
      }
      // A fork can appear in an earlier folder while later folders are being read.
      return !(await readFolders(paths, dates)).some(changed)
    }
  }
}
