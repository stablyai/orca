import { lstat, readlink, realpath } from 'node:fs/promises'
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
// Windows env vars cap at 32 KB: above this count, let the helper list the lock folder instead.
const MAX_SCOPED_SWEEP_IDS = 200

type HomeLockState = ThreadLockSweepResult | 'absent' | 'unreadable'

export type CodexWriterLockSession = {
  /** Sweeps stale locks once per canonical lock folder; respects `signal` between and during probes. */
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
}

export type CodexWriterLockSessionDeps = {
  sweepLockFolder?: (
    locksDir: string,
    sweepIds?: readonly string[],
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
  // Keyed by normalized canonical locksDir path so aliased homes share a single sweep.
  const dirStates = new Map<string, ThreadLockSweepResult>()
  const homeDirKeys = new Map<string, { state: HomeLockState; locksDir: string }>()
  let helperUnavailable = false

  const prepareHome = async (
    home: string,
    sweepIds: readonly string[],
    signal?: AbortSignal
  ): Promise<{ state: HomeLockState; locksDir: string }> => {
    signal?.throwIfAborted()
    const homeKey = normalizeRuntimePathForComparison(home)
    const cached = homeDirKeys.get(homeKey)
    if (cached) {
      return cached
    }
    const locksDir = join(home, WRITER_LOCKS)
    if (await pathCrossesIntoWsl(locksDir)) {
      const result = { state: 'unreadable' as const, locksDir }
      homeDirKeys.set(homeKey, result)
      return result
    }
    let entry
    try {
      entry = await lstat(locksDir)
    } catch (error) {
      const state: HomeLockState = isDefinitiveAbsence(error) ? 'absent' : 'unreadable'
      const result = { state, locksDir }
      homeDirKeys.set(homeKey, result)
      return result
    }
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      const result = { state: 'unreadable' as const, locksDir }
      homeDirKeys.set(homeKey, result)
      return result
    }
    let realLocksDir: string
    try {
      realLocksDir = await realpath(locksDir)
    } catch {
      const result = { state: 'unreadable' as const, locksDir }
      homeDirKeys.set(homeKey, result)
      return result
    }
    const dirKey = normalizeRuntimePathForComparison(realLocksDir)
    let state = dirStates.get(dirKey)
    if (!state) {
      if (helperUnavailable) {
        state = 'unavailable'
      } else {
        state = await sweepLockFolder(realLocksDir, sweepIds, { signal })
        if (state === 'unavailable') {
          helperUnavailable = true
        }
      }
      dirStates.set(dirKey, state)
    }
    const result = { state, locksDir: realLocksDir }
    homeDirKeys.set(homeKey, result)
    return result
  }

  return {
    prepare: async (homes, sweepThreadIds = [], signal) => {
      const uniqueIds =
        sweepThreadIds.length > 0 && sweepThreadIds.length <= MAX_SCOPED_SWEEP_IDS
          ? [...new Set(sweepThreadIds.map((id) => id.toLowerCase()))]
          : []
      for (const home of homes) {
        signal?.throwIfAborted()
        await prepareHome(home, uniqueIds, signal)
      }
    },
    isOpen: async (homes, stem, signal) => {
      signal?.throwIfAborted()
      const ids = extractCodexLockIds(stem)
      if (ids.length === 0) {
        return true
      }
      let keepsLocks = false
      for (const home of homes) {
        const { state, locksDir } = await prepareHome(home, [], signal)
        if (state === 'unreadable') {
          return true
        }
        if (state !== 'absent') {
          keepsLocks = true
        }
        // Always check `<locksDir>/<id>.lock` even when `locksDir` was absent at sweep start:
        // Codex may create the folder and open a thread mid-sweep.
        for (const id of ids) {
          try {
            await lstat(join(locksDir, `${id}.lock`))
            return true
          } catch (error) {
            if (!isDefinitiveAbsence(error)) {
              return true
            }
          }
        }
      }
      // Fail-safe for pre-lock Codex versions: delete only if some home has `thread-writer-locks/`.
      return !keepsLocks
    }
  }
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
