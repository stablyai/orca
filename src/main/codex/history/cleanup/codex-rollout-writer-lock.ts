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

type HomeLockState = ThreadLockSweepResult | 'absent'

export type CodexWriterLockSession = {
  /** Sweeps stale locks once per real lock folder; safe to call repeatedly as homes are seen. */
  prepare(homes: readonly string[], sweepThreadIds?: readonly string[]): Promise<void>
  /** O(1) `lstat` check per home/id after the upfront sweep — never spawns a helper per candidate. */
  isOpen(homes: readonly string[], stem: string): Promise<boolean>
}

export type CodexWriterLockSessionDeps = {
  sweepLockFolder?: (
    locksDir: string,
    sweepIds?: readonly string[]
  ) => Promise<ThreadLockSweepResult>
}

export function extractCodexLockIds(stem: string): string[] {
  const matches = basename(stem).toLowerCase().match(UUID_PATTERN)
  return matches ? [...new Set(matches)] : []
}

/**
 * Sweep-scoped writer-lock checker: runs at most one stale-lock sweep per real lock folder and
 * caches helper unavailability or contention across the entire operation.
 */
export function createCodexWriterLockSession(
  deps: CodexWriterLockSessionDeps = {}
): CodexWriterLockSession {
  const sweepLockFolder = deps.sweepLockFolder ?? sweepCodexThreadLockFolder
  // Keyed by normalized real locksDir path so homes symlinking one lock dir share a single sweep.
  const dirStates = new Map<string, HomeLockState>()
  const homeDirKeys = new Map<string, { state: HomeLockState; locksDir: string }>()
  let helperUnavailable = false

  const prepareHome = async (
    home: string,
    sweepIds: readonly string[]
  ): Promise<{ state: HomeLockState; locksDir: string }> => {
    const homeKey = normalizeRuntimePathForComparison(home)
    const cached = homeDirKeys.get(homeKey)
    if (cached) {
      return cached
    }
    const locksDir = join(home, WRITER_LOCKS)
    let entry
    try {
      entry = await lstat(locksDir)
    } catch (error) {
      const state: HomeLockState = isDefinitiveAbsence(error) ? 'absent' : 'unknown'
      const result = { state, locksDir }
      homeDirKeys.set(homeKey, result)
      return result
    }
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      const result = { state: 'unknown' as const, locksDir }
      homeDirKeys.set(homeKey, result)
      return result
    }
    let realLocksDir: string
    try {
      if (entry.isSymbolicLink() && process.platform === 'win32') {
        const rawTarget = await readlink(locksDir)
        const plain = rawTarget
          .replace(/\//g, '\\')
          .replace(/^\\\\[?.]\\UNC\\/i, '\\\\')
          .replace(/^\\\\[?.]\\/, '')
        if (parseWslUncPath(resolve(dirname(locksDir), plain)) !== null) {
          const result = { state: 'unknown' as const, locksDir }
          homeDirKeys.set(homeKey, result)
          return result
        }
      }
      realLocksDir = entry.isSymbolicLink() ? await realpath(locksDir) : locksDir
    } catch {
      const result = { state: 'unknown' as const, locksDir }
      homeDirKeys.set(homeKey, result)
      return result
    }
    const dirKey = normalizeRuntimePathForComparison(realLocksDir)
    let state = dirStates.get(dirKey)
    if (!state) {
      if (helperUnavailable) {
        state = 'unavailable'
      } else {
        state = await sweepLockFolder(realLocksDir, sweepIds)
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
    prepare: async (homes, sweepThreadIds = []) => {
      const uniqueIds =
        sweepThreadIds.length > 0 && sweepThreadIds.length <= MAX_SCOPED_SWEEP_IDS
          ? [...new Set(sweepThreadIds.map((id) => id.toLowerCase()))]
          : []
      for (const home of homes) {
        await prepareHome(home, uniqueIds)
      }
    },
    isOpen: async (homes, stem) => {
      const ids = extractCodexLockIds(stem)
      if (ids.length === 0) {
        return true
      }
      for (const home of homes) {
        const { state, locksDir } = await prepareHome(home, [])
        if (state === 'absent') {
          continue
        }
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
      return false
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
