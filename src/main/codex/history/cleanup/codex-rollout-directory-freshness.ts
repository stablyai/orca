import { opendir, realpath, stat } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'

const MAX_BOUNDED_DIR_ENTRIES = 256
const COARSE_MTIME_WINDOW_MS = 100

type WatchedDirState =
  | { exists: false }
  | {
      exists: true
      kind: 'sessions' | 'archived'
      dev: bigint
      ino: bigint
      mtimeNs: bigint
      ctimeNs: bigint
      size: bigint
      small: boolean
      freshAtRecord: boolean
      rechecked: boolean
    }

export type RolloutDirectoryFreshness = {
  recordAbsent(dirPath: string): void
  recordAlias(rawDir: string, realDir: string): void
  recordWalked(
    dirPath: string,
    kind: 'sessions' | 'archived',
    dirStat: BigIntStats,
    entryCount: number
  ): void
  noteUnlinked(dirPath: string): Promise<void>
  isSafeForCandidate(
    homes: readonly string[],
    targetFilePath: string,
    listedIds: ReadonlySet<string>,
    options?: { includeSessions?: boolean; signal?: AbortSignal }
  ): Promise<boolean>
}

function sameDirStat(a: Extract<WatchedDirState, { exists: true }>, b: BigIntStats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.size === b.size
  )
}

function todayDateSegments(): [string, string, string][] {
  const now = new Date()
  const utc: [string, string, string] = [
    String(now.getUTCFullYear()),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0')
  ]
  const local: [string, string, string] = [
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ]
  return utc.join('/') === local.join('/') ? [utc] : [utc, local]
}

async function boundedDirHasUnlistedEntry(
  dirPath: string,
  listedIds: ReadonlySet<string>,
  knownDirs: ReadonlyMap<string, WatchedDirState>,
  signal?: AbortSignal
): Promise<boolean> {
  let dir
  try {
    dir = await opendir(dirPath)
  } catch {
    return true
  }
  let count = 0
  try {
    for await (const entry of dir) {
      signal?.throwIfAborted()
      count += 1
      if (count > MAX_BOUNDED_DIR_ENTRIES) {
        return true
      }
      if (entry.isDirectory()) {
        if (!knownDirs.get(join(dirPath, entry.name))?.exists) {
          return true
        }
        continue
      }
      if (!entry.isFile()) {
        continue
      }
      const rolloutId = codexPhysicalRolloutId(entry.name)
      if (rolloutId && !listedIds.has(rolloutId)) {
        return true
      }
    }
    return false
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return true
  }
}

/**
 * O(1) bounded directory-freshness guard: tracks walked `sessions/` and `archived_sessions/`
 * stamps so pre-delete checks detect new or restored children without a full rescan.
 */
export function createRolloutDirectoryFreshness(): RolloutDirectoryFreshness {
  const stamps = new Map<string, WatchedDirState>()
  const aliases = new Map<string, string>()

  const checkDir = async (
    rawDir: string,
    kind: 'sessions' | 'archived',
    listedIds: ReadonlySet<string>,
    signal?: AbortSignal
  ): Promise<boolean> => {
    signal?.throwIfAborted()
    let currentStat: BigIntStats
    try {
      currentStat = await stat(rawDir, { bigint: true })
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        const mapped = aliases.get(rawDir)
        const prior = (mapped ? stamps.get(mapped) : undefined) ?? stamps.get(rawDir)
        return prior === undefined || !prior.exists
      }
      return false
    }
    const realDir = await realpath(rawDir).catch(() => null)
    if (!realDir) {
      return false
    }
    const recorded = stamps.get(realDir) ?? stamps.get(rawDir)
    if (!recorded || !recorded.exists) {
      return false
    }
    if (sameDirStat(recorded, currentStat)) {
      if (!recorded.freshAtRecord || recorded.rechecked || !recorded.small) {
        return true
      }
      const hasNew = await boundedDirHasUnlistedEntry(realDir, listedIds, stamps, signal)
      if (hasNew) {
        return false
      }
      recorded.rechecked = true
      return true
    }
    // Any external mutation in archived_sessions/ (add or restore-out) makes the snapshot uncertain.
    if (kind === 'archived' || !recorded.small) {
      return false
    }
    const hasNew = await boundedDirHasUnlistedEntry(realDir, listedIds, stamps, signal)
    if (hasNew) {
      return false
    }
    stamps.set(realDir, {
      ...recorded,
      dev: currentStat.dev,
      ino: currentStat.ino,
      mtimeNs: currentStat.mtimeNs,
      ctimeNs: currentStat.ctimeNs,
      size: currentStat.size,
      freshAtRecord: false,
      rechecked: true
    })
    return true
  }

  return {
    recordAbsent: (dirPath) => {
      if (!stamps.get(dirPath)?.exists) {
        stamps.set(dirPath, { exists: false })
      }
    },
    recordAlias: (rawDir, realDir) => {
      aliases.set(rawDir, realDir)
    },
    recordWalked: (dirPath, kind, dirStat, entryCount) => {
      const mtimeMs = Number(dirStat.mtimeNs / 1_000_000n)
      stamps.set(dirPath, {
        exists: true,
        kind,
        dev: dirStat.dev,
        ino: dirStat.ino,
        mtimeNs: dirStat.mtimeNs,
        ctimeNs: dirStat.ctimeNs,
        size: dirStat.size,
        small: entryCount <= MAX_BOUNDED_DIR_ENTRIES,
        freshAtRecord: Math.abs(Date.now() - mtimeMs) < COARSE_MTIME_WINDOW_MS,
        rechecked: false
      })
    },
    noteUnlinked: async (dirPath) => {
      const realDir = await realpath(dirPath).catch(() => dirPath)
      const recorded = stamps.get(realDir) ?? stamps.get(dirPath)
      if (!recorded || !recorded.exists) {
        return
      }
      const nextStat = await stat(realDir, { bigint: true }).catch(() => null)
      if (!nextStat) {
        return
      }
      stamps.set(realDir, {
        ...recorded,
        dev: nextStat.dev,
        ino: nextStat.ino,
        mtimeNs: nextStat.mtimeNs,
        ctimeNs: nextStat.ctimeNs,
        size: nextStat.size,
        freshAtRecord: false,
        rechecked: true
      })
    },
    isSafeForCandidate: async (homes, targetFilePath, listedIds, options = {}) => {
      const { includeSessions = true, signal } = options
      const watched: { path: string; kind: 'sessions' | 'archived' }[] = []
      const seenPaths = new Set<string>()
      const add = (dirPath: string, kind: 'sessions' | 'archived'): void => {
        if (!seenPaths.has(dirPath)) {
          seenPaths.add(dirPath)
          watched.push({ path: dirPath, kind })
        }
      }
      if (includeSessions) {
        add(dirname(targetFilePath), 'sessions')
      }
      const dates = includeSessions ? todayDateSegments() : []
      for (const home of homes) {
        add(join(home, 'archived_sessions'), 'archived')
        if (includeSessions) {
          const sessionsRoot = join(home, 'sessions')
          add(sessionsRoot, 'sessions')
          for (const [year, month, day] of dates) {
            add(join(sessionsRoot, year), 'sessions')
            add(join(sessionsRoot, year, month), 'sessions')
            add(join(sessionsRoot, year, month, day), 'sessions')
          }
        }
      }
      for (const { path: dirPath, kind } of watched) {
        if (!(await checkDir(dirPath, kind, listedIds, signal))) {
          return false
        }
      }
      return true
    }
  }
}
