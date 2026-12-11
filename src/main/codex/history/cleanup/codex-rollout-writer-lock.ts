import { lstat, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  sweepCodexThreadLockFolder,
  WRITER_LOCKS,
  type ThreadLockSweepResult
} from '../shared-store/codex-thread-writer-locks'

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

type HomeLockState = ThreadLockSweepResult | 'absent' | 'unreadable'
type ResolvedHomeLocks = { state: HomeLockState; locksDir: string; dirKey?: string }

export type CodexWriterLockStatus = 'free' | 'openInCodex' | 'noWriterLocks'

export type CodexWriterLockSession = {
  /** Sweeps stale locks for the given candidate IDs per canonical lock folder. */
  prepare(
    homes: readonly string[],
    sweepThreadIds?: readonly string[],
    signal?: AbortSignal
  ): Promise<void>
  /**
   * O(1) `lstat` check per home/id after the upfront sweep — never spawns a helper per candidate.
   * Fail-safe for older Codex versions: keeps everything unless at least one home has a lock dir.
   */
  isOpen(homes: readonly string[], stem: string, signal?: AbortSignal): Promise<boolean>
  /** Distinguishes an active/unreadable lock (`openInCodex`) from missing lock dirs (`noWriterLocks`). */
  check?(
    homes: readonly string[],
    stem: string,
    signal?: AbortSignal
  ): Promise<CodexWriterLockStatus>
}

export type CodexWriterLockSessionDeps = {
  sweepLockFolder?: (
    locksDir: string,
    sweepIds: readonly string[],
    options?: { signal?: AbortSignal }
  ) => Promise<ThreadLockSweepResult>
}

export function extractCodexLockIds(stem: string): string[] {
  const matches = basename(stem).toLowerCase().match(UUID_PATTERN)
  return matches ? [...new Set(matches)] : []
}

async function pathCrossesIntoWsl(targetPath: string): Promise<boolean> {
  if (process.platform !== 'win32') {
    return false
  }
  const chain: string[] = []
  for (let current = targetPath; dirname(current) !== current; current = dirname(current)) {
    chain.unshift(current)
  }
  for (const segment of chain) {
    const rawTarget = await readlink(segment).catch(() => null)
    if (rawTarget === null) {
      continue
    }
    const plain = rawTarget
      .replace(/\//g, '\\')
      .replace(/^\\\\[?.]\\UNC\\/i, '\\\\')
      .replace(/^\\\\[?.]\\/, '')
    if (parseWslUncPath(resolve(dirname(segment), plain)) !== null) {
      return true
    }
  }
  return false
}

/**
 * Sweep-scoped writer-lock checker: canonicalizes lock folders across ancestor/leaf symlinks, runs
 * at most one stale-lock sweep per canonical lock folder, and keeps per-candidate checks to `lstat`.
 */
export function createCodexWriterLockSession(
  deps: CodexWriterLockSessionDeps = {}
): CodexWriterLockSession {
  const sweepLockFolder = deps.sweepLockFolder ?? sweepCodexThreadLockFolder
  // Keyed by physical lock-folder identity so aliased homes share swept IDs without merging
  // distinct POSIX paths (e.g. NFC vs NFD) or reusing stale symlink targets across checks.
  const dirStates = new Map<string, ThreadLockSweepResult>()
  const sweptIdsByDir = new Map<string, Set<string>>()
  const preparedDirKeys = new Map<string, string | null>()
  let helperUnavailable = false

  const resolveHome = async (
    home: string,
    needCanonicalPath: boolean
  ): Promise<ResolvedHomeLocks> => {
    const locksDir = join(home, WRITER_LOCKS)
    if (await pathCrossesIntoWsl(locksDir)) {
      return { state: 'unreadable', locksDir }
    }
    let entry
    try {
      entry = await lstat(locksDir)
    } catch (error) {
      return { state: isDefinitiveAbsence(error) ? 'absent' : 'unreadable', locksDir }
    }
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      return { state: 'unreadable', locksDir }
    }
    let dirStat = entry
    if (entry.isSymbolicLink()) {
      try {
        dirStat = await stat(locksDir)
      } catch {
        return { state: 'unreadable', locksDir }
      }
      if (!dirStat.isDirectory()) {
        return { state: 'unreadable', locksDir }
      }
    }
    if (process.platform === 'win32' || needCanonicalPath) {
      let realLocksDir: string
      try {
        realLocksDir = await realpath(locksDir)
      } catch {
        return { state: 'unreadable', locksDir }
      }
      const dirKey =
        process.platform === 'win32'
          ? normalizeRuntimePathForComparison(realLocksDir)
          : `${dirStat.dev}:${dirStat.ino}`
      return { state: 'swept', locksDir: realLocksDir, dirKey }
    }
    return { state: 'swept', locksDir, dirKey: `${dirStat.dev}:${dirStat.ino}` }
  }

  const prepareHome = async (
    home: string,
    sweepIds: readonly string[],
    signal?: AbortSignal
  ): Promise<ResolvedHomeLocks> => {
    signal?.throwIfAborted()
    const resolved = await resolveHome(home, true)
    if (!resolved.dirKey) {
      if (resolved.state === 'absent' && !preparedDirKeys.has(home)) {
        preparedDirKeys.set(home, null)
      }
      return resolved
    }
    const { dirKey, locksDir } = resolved
    if (!preparedDirKeys.has(home) || preparedDirKeys.get(home) === null) {
      preparedDirKeys.set(home, dirKey)
    }
    let state = dirStates.get(dirKey)
    if (state === 'unavailable' || state === 'unknown') {
      return { state, locksDir, dirKey }
    }
    const alreadySwept = sweptIdsByDir.get(dirKey)
    const unsweptIds = alreadySwept ? sweepIds.filter((id) => !alreadySwept.has(id)) : sweepIds
    if (unsweptIds.length > 0) {
      if (helperUnavailable) {
        state = 'unavailable'
      } else {
        state = await sweepLockFolder(locksDir, unsweptIds, { signal })
        if (state === 'unavailable') {
          helperUnavailable = true
        }
      }
      dirStates.set(dirKey, state)
      if (state === 'swept') {
        const swept = alreadySwept ?? new Set<string>()
        for (const id of unsweptIds) {
          swept.add(id)
        }
        sweptIdsByDir.set(dirKey, swept)
      }
    }
    return { state: state ?? 'swept', locksDir, dirKey }
  }

  const check = async (
    homes: readonly string[],
    stem: string,
    signal?: AbortSignal
  ): Promise<CodexWriterLockStatus> => {
    signal?.throwIfAborted()
    const ids = extractCodexLockIds(stem)
    if (ids.length === 0) {
      return 'openInCodex'
    }
    let keepsLocks = false
    for (const home of homes) {
      signal?.throwIfAborted()
      // Re-resolve per check (exact home path, no cached locksDir) so retargeted symlinks and
      // distinct Unicode path forms always probe their live lock folder.
      const resolved = await resolveHome(home, false)
      if (resolved.state === 'unreadable') {
        return 'openInCodex'
      }
      const prepared = preparedDirKeys.get(home)
      if (prepared !== undefined && prepared !== null && resolved.dirKey !== prepared) {
        return 'openInCodex'
      }
      if (resolved.state !== 'absent') {
        keepsLocks = true
      }
      // Always check `<locksDir>/<id>.lock` even when `locksDir` was absent at sweep start:
      // Codex may create the folder and open a thread mid-sweep.
      for (const id of ids) {
        try {
          await lstat(join(resolved.locksDir, `${id}.lock`))
          return 'openInCodex'
        } catch (error) {
          if (!isDefinitiveAbsence(error)) {
            return 'openInCodex'
          }
        }
      }
    }
    // Fail-safe for pre-lock Codex versions: delete only if some home has `thread-writer-locks/`.
    return keepsLocks ? 'free' : 'noWriterLocks'
  }

  return {
    prepare: async (homes, sweepThreadIds = [], signal) => {
      const uniqueIds = [...new Set(sweepThreadIds.map((id) => id.toLowerCase()))]
      for (const home of homes) {
        signal?.throwIfAborted()
        await prepareHome(home, uniqueIds, signal)
      }
    },
    check,
    isOpen: async (homes, stem, signal) => (await check(homes, stem, signal)) !== 'free'
  }
}

/** Prepares writer-lock sweeps for candidate Codex targets, ignoring non-Abort home listing errors. */
export async function prepareCodexRolloutWriterLocks(
  writerLocks: CodexWriterLockSession,
  targets: readonly { agent: string; filePath: string }[],
  listHomes: () => Promise<{ homes: readonly string[] }>,
  signal?: AbortSignal
): Promise<void> {
  const sweepIds = targets.flatMap((target) =>
    target.agent === 'codex' ? extractCodexLockIds(target.filePath) : []
  )
  if (sweepIds.length === 0) {
    return
  }
  const homes = await listHomes()
    .then((listed) => listed.homes)
    .catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      return []
    })
  if (homes.length > 0) {
    await writerLocks.prepare(homes, sweepIds, signal)
  }
}

/** Checks writer-lock status, falling back to `isOpen` for minimal custom session implementations. */
export async function checkCodexWriterLockStatus(
  writerLocks: CodexWriterLockSession,
  homes: readonly string[],
  stem: string,
  signal?: AbortSignal
): Promise<CodexWriterLockStatus> {
  if (writerLocks.check) {
    return writerLocks.check(homes, stem, signal)
  }
  return (await writerLocks.isOpen(homes, stem, signal)) ? 'openInCodex' : 'free'
}

/** Positive proof that some home currently holds this thread's writer lock. */
export async function hasCodexWriterLock(homes: readonly string[], stem: string): Promise<boolean> {
  const ids = extractCodexLockIds(stem)
  for (const home of homes) {
    for (const id of ids) {
      try {
        await lstat(join(home, WRITER_LOCKS, `${id}.lock`))
        return true
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          return false
        }
      }
    }
  }
  return false
}
